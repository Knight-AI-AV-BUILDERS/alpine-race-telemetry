"""Local clip ingest and review helpers. No API calls, auto-downloads or model installs."""
import argparse
import hashlib
import json
import math
import re
import subprocess
from fractions import Fraction
from pathlib import Path
from statistics import median

US = 1_000_000


def local(path):
    p = Path(path).resolve(strict=True)
    if not p.is_file():
        raise ValueError('Input must be a local file.')
    return p


def sample_hash(path):
    size = path.stat().st_size
    with path.open('rb') as f:
        first = f.read(1024 * 1024)
        f.seek(max(0, size - 1024 * 1024))
        return hashlib.sha256(str(size).encode() + first + f.read(1024 * 1024)).hexdigest()


def time_of(frame):
    if frame.pts is None or frame.time_base is None:
        raise ValueError('Decoded frame has no presentation timestamp; do not infer it from FPS.')
    return Fraction(frame.pts) * frame.time_base


def stream_metadata(path, container, stream):
    return {
        'file': path.name, 'bytes': path.stat().st_size,
        'headTailFingerprintSha256': sample_hash(path),
        'codec': stream.codec_context.name, 'width': stream.width, 'height': stream.height,
        'reportedAverageFps': str(stream.average_rate) if stream.average_rate else None,
        'streamTimeBase': str(stream.time_base), 'streamStartPts': stream.start_time,
        'streamDurationPts': stream.duration,
        'containerDurationUs': container.duration,
    }


def video_stream(c):
    if not c.streams.video:
        raise ValueError('No video stream.')
    stream = c.streams.video[0]
    stream.codec_context.thread_count = 2
    return stream


def probe(args):
    import av
    from itertools import islice
    path = local(args.input)
    with av.open(str(path)) as c:
        stream = video_stream(c)
        report = stream_metadata(path, c, stream)
        pts = [time_of(f) for f in islice(c.decode(stream), 120)]
        gaps = [round((b-a)*US) for a,b in zip(pts,pts[1:])]
        report.update(decodedSampleFrames=len(pts), firstSampleTimestampUs=round(pts[0]*US) if pts else None,
                      sampleStepUs={'min':min(gaps),'median':median(gaps),'max':max(gaps)} if gaps else None)
    return report


def extract_frames(path, output, subdir, start, span, *, frame_limit, expected_size=None, originals=None):
    import av
    (output/subdir).mkdir()
    records, first = [], None
    with av.open(str(path)) as c:
        stream = video_stream(c)
        meta = stream_metadata(path, c, stream)
        zero = Fraction(stream.start_time or 0) * stream.time_base
        if start:
            c.seek(int((zero+start)/stream.time_base), stream=stream, backward=True, any_frame=False)
        size = expected_size
        for f in c.decode(stream):
            abs_t = time_of(f)
            if abs_t-zero < start:
                continue
            if first is None:
                first=abs_t
            dt=abs_t-first
            if dt >= span:
                break
            t = round(dt*US)
            if records and t <= records[-1]['tUs']:
                raise ValueError('Original presentation times must increase strictly.')
            if len(records)>=frame_limit:
                raise ValueError('Frame budget exceeded. Select a shorter window.')
            if size is None:
                size=(f.width,f.height)
            if (f.width,f.height)!=size:
                raise ValueError('Frame dimensions changed; split at the source change.')
            if size[0]>4096 or size[1]>4096:
                raise ValueError('The local viewer accepts frames up to 4096 pixels per side.')
            record={'tUs':t,'sourcePts':str(f.pts),'timeBase':str(f.time_base)}
            if originals is not None and not records:
                from PIL import Image, ImageChops, ImageStat
                with Image.open(output/originals[0]) as original:
                    error=ImageStat.Stat(ImageChops.difference(original.convert('RGB'),f.to_image().convert('RGB'))).mean
                meta['firstFrameMeanAbsoluteRgbDifference']=round(sum(error)/3,4)
                if max(error)>10:
                    raise ValueError('Expanded frame zero disagrees with the original; review alignment and color before importing.')
            if originals is None or t not in originals:
                filename=f'{subdir}/{len(records):06d}.webp'
                f.to_image().save(output/filename,format='WEBP',lossless=True,method=2)
                record['file']=filename
            records.append(record)
    if len(records)<2:
        raise ValueError('Clip has fewer than two decoded frames in the requested window.')
    meta.update(firstDecodedSourceUs=round(first*US), clipFrameCount=len(records), decodedWidth=size[0], decodedHeight=size[1])
    return records,meta,size


def extract(args):
    source = local(args.input)
    start, span = Fraction(args.start), Fraction(args.seconds)
    if start<0 or not 0<span<=15:
        raise ValueError('Choose a nonnegative start and a clip of at most 15 seconds.')
    if args.expanded and not (args.method and args.aligned):
        raise ValueError('For an expanded render, identify the method and confirm that its frame zero matches the first extracted source frame.')
    out = Path(args.out).resolve()
    out.mkdir(parents=True,exist_ok=False)
    frames,source_meta,size=extract_frames(source,out,'frames',start,span,frame_limit=3600)
    doc={'version':1,'kind':'source','discipline':args.discipline,'title':args.title,'width':size[0],'height':size[1],
         'credit':args.credit,'source':source_meta,'frames':frames,'observations':[],'matches':[]}
    if args.expanded:
        end=frames[-1]['tUs']
        originals={x['tUs']:x['file'] for x in frames}
        ext,meta,_=extract_frames(local(args.expanded),out,'expanded',Fraction(0),Fraction(end*2+1,2*US),frame_limit=7200,expected_size=size,originals=originals)
        if end-ext[-1]['tUs'] > max(b['tUs']-a['tUs'] for a,b in zip(frames,frames[1:])):
            raise ValueError('The expanded render does not cover the selected source interval.')
        if ext[-1]['tUs'] != end:
            ext.append({'tUs':end})  # Display the actual final original; never extrapolate image pixels.
        doc['expanded']={'method':args.method,'source':meta,'alignment':'Operator supplied a time-aligned render. Frame-zero pixel sanity check only; verify landmarks throughout.', 'frames':ext}
    (out/'frames.json').write_text(json.dumps(doc,indent=2)+'\n',encoding='utf-8')
    return {'bundle':str(out),'source':source_meta,'lastOriginalUs':frames[-1]['tUs'],'expandedFrames':len(doc.get('expanded',{}).get('frames',[]))}


def read_bundle(root):
    root=Path(root).resolve(strict=True)
    doc=json.loads((root/'frames.json').read_text('utf-8'))
    if doc.get('kind')!='source' or doc.get('version')!=1:
        raise ValueError('Expected an original-source bundle.')
    return root,doc


def interpolate(args):
    """CPU baseline on one selected continuous shot. The output is always a separate render."""
    from imageio_ffmpeg import get_ffmpeg_exe
    source=local(args.input)
    start,span,rate=Fraction(args.start),Fraction(args.seconds),Fraction(args.fps)
    out=Path(args.out).resolve()
    if not (args.single_shot and start>=0 and 0<span<=15 and 24<=rate<=240 and out.suffix.lower()=='.mp4' and not out.exists()):
        raise ValueError('Choose one confirmed continuous shot, 24–240 fps, up to 15 seconds, and a new MP4 path.')
    command=[get_ffmpeg_exe(),'-hide_banner','-loglevel','error','-n','-threads','2','-ss',f'{float(start):.9f}','-i',str(source),'-t',f'{float(span):.9f}',
             '-an','-filter_threads','2','-vf',f'format=yuv444p,minterpolate=fps={rate}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=fdiff',
             '-c:v','libx264','-preset','veryfast','-crf','0','-threads','2','-video_track_timescale',str(rate.numerator*1000),str(out)]
    subprocess.run(command,check=True)
    return {'file':str(out),'targetFps':str(rate),'method':'FFmpeg motion-compensated optical flow','synthesized':True,'verifyAlignmentAndArtifacts':True}


def track(args):
    """Single-point LK proposal on one operator-selected continuous shot. Never bridge a failure."""
    import cv2
    import numpy as np
    cv2.setNumThreads(2)
    root,doc=read_bundle(args.bundle)
    rows=doc['frames']; start,end=args.start_frame,args.end_frame
    if not (0<=start<end<len(rows) and 0<=args.x<=1 and 0<=args.y<=1 and args.shot.strip()):
        raise ValueError('Choose a valid shot range, seed point and shot label.')
    def image(i):
        name=rows[i]['file']
        if not re.fullmatch(r'frames/\d{6}\.webp',name):
            raise ValueError('Invalid source frame file.')
        frame=cv2.imread(str(root/name),cv2.IMREAD_GRAYSCALE)
        if frame is None or frame.shape!=(doc['height'],doc['width']):
            raise ValueError(f'Frame {i} is missing or dimensions disagree.')
        return frame
    prev=image(start); h,w=prev.shape
    point=np.array([[[args.x*(w-1),args.y*(h-1)]]],dtype=np.float32)
    proposals=[{'frame':start,'x':args.x,'y':args.y,'visible':True,'shot':args.shot,'origin':'manual'}]
    stop_reason=None
    for i in range(start+1,end+1):
        cur=image(i)
        p,status,err=cv2.calcOpticalFlowPyrLK(prev,cur,point,None,winSize=(21,21),maxLevel=3)
        back,back_ok,_=cv2.calcOpticalFlowPyrLK(cur,prev,p,None,winSize=(21,21),maxLevel=3) if p is not None and status[0,0] else (None,None,None)
        error=float(np.linalg.norm(point-back)) if back is not None and back_ok[0,0] else math.inf
        x,y=(float(v) for v in p[0,0]) if p is not None else (-1,-1)
        # Luma-change and forward/back checks are conservative heuristics, not occlusion probabilities.
        cut=float(np.mean(cv2.absdiff(prev,cur)))>48
        if cut or error>1.25 or not (0<=x<w-1 and 0<=y<h-1) or not (err is not None and err[0,0]<25):
            stop_reason='cut or inconsistent flow'
            proposals.append({'frame':i,'visible':False,'shot':args.shot,'origin':'tracker'})
            break
        proposals.append({'frame':i,'x':x/(w-1),'y':y/(h-1),'visible':True,'shot':args.shot,'origin':'tracker','confidence':round(max(0.,1-error/1.25),3)})
        prev,point=cur,p
    prior={p['frame']:p for p in doc.get('observations',[])}
    for p in proposals:
        old=prior.get(p['frame'])
        if old and old.get('origin')=='manual':
            continue
        prior[p['frame']]={**p,**({'speed':old['speed']} if old and old.get('speed') else {})}
    doc['observations']=sorted(prior.values(),key=lambda p:p['frame'])
    doc['trackingProposal']={'method':'OpenCV pyramidal LK with backward consistency','reviewRequired':True,'requested':[start,end],'stop':stop_reason,'lastFrame':proposals[-1]['frame']}
    out=Path(args.out)
    with out.open('x',encoding='utf-8') as f:
        json.dump(doc,f,indent=2); f.write('\n')
    return {'proposal':str(out.resolve()),'frames':len(proposals),'stop':stop_reason,'reviewRequired':True}


def speed(args):
    _,doc=read_bundle(args.bundle)
    frames=doc['frames']; a,b=args.from_frame,args.to_frame
    d,du,tu=args.distance_m,args.distance_uncertainty_m,args.time_uncertainty_s
    if not (0<=a<b<len(frames) and 0<=du<d and tu>=0 and all(math.isfinite(x) for x in [d,du,tu]) and args.evidence.strip()):
        raise ValueError('Supply ordered frame landmarks, positive calibrated distance and evidence.')
    dt=(frames[b]['tUs']-frames[a]['tUs'])/US
    if not dt>tu:
        raise ValueError('Timing uncertainty must be less than the measured interval.')
    return {'kind':'section-average estimate','sourceFrames':[a,b],'intervalSeconds':dt,
            'kmh':3.6*d/dt,'boundsKmh':[3.6*(d-du)/(dt+tu),3.6*(d+du)/(dt-tu)],'distanceM':d,
            'distanceUncertaintyM':du,'intervalUncertaintyS':tu,'evidence':args.evidence}


def main():
    p=argparse.ArgumentParser(description=__doc__); s=p.add_subparsers(required=True)
    q=s.add_parser('probe');q.add_argument('input');q.set_defaults(run=probe)
    q=s.add_parser('extract');q.add_argument('input');q.add_argument('--out',required=True);q.add_argument('--start',default='0');q.add_argument('--seconds',default='15')
    q.add_argument('--discipline',choices=['DH','SG'],required=True);q.add_argument('--title',required=True);q.add_argument('--credit',default='')
    q.add_argument('--expanded');q.add_argument('--method');q.add_argument('--aligned',action='store_true');q.set_defaults(run=extract)
    q=s.add_parser('interpolate');q.add_argument('input');q.add_argument('--out',required=True);q.add_argument('--start',default='0');q.add_argument('--seconds',required=True)
    q.add_argument('--fps',default='240');q.add_argument('--single-shot',action='store_true');q.set_defaults(run=interpolate)
    q=s.add_parser('track');q.add_argument('bundle');q.add_argument('--out',required=True);q.add_argument('--start-frame',type=int,required=True);q.add_argument('--end-frame',type=int,required=True)
    q.add_argument('--x',type=float,required=True);q.add_argument('--y',type=float,required=True);q.add_argument('--shot',required=True);q.set_defaults(run=track)
    q=s.add_parser('speed');q.add_argument('bundle');q.add_argument('--from-frame',type=int,required=True);q.add_argument('--to-frame',type=int,required=True)
    q.add_argument('--distance-m',type=float,required=True);q.add_argument('--distance-uncertainty-m',type=float,required=True);q.add_argument('--time-uncertainty-s',type=float,required=True);q.add_argument('--evidence',required=True);q.set_defaults(run=speed)
    args=p.parse_args();print(json.dumps(args.run(args),indent=2))


if __name__=='__main__':
    main()
