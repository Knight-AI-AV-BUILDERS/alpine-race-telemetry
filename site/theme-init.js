// Apply the saved theme before first paint (a classic script, so it runs before CSS paints).
try { const t = localStorage.getItem('kineticus.theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch { /* storage blocked */ }
