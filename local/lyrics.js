// ==========================================
// --- LYRICS.JS ---
// Handles: Lyrics fetching, display, editing, syncing, retry UI
// Loaded BEFORE renderer.js in index.html
// ==========================================
// ==========================================
// --- LYRIC STATE VARIABLES ---
// ==========================================
// NOTE: lyrics, lyrIdx, lyricsEnabled, isEditing, isUserScrolling,
//       lyricScrollTimeout, songSyncOffset are declared in renderer.js
//       as shared globals. This file only USES them.

// 🔥 NEW: Flawless Unique ID generator for lyrics sync & saving
function getLyricTrackId(s) {
    if (!s) return 'unknown';
    return s.isOnline ? s.t + '::' + s.a : s.p;
}

// Retry UI state
let currentRetryData = [];
let selectedRetryIndex = null;

// ==========================================
// --- TOGGLE LYRICS ON/OFF ---
// ==========================================
function toggleLyrics() {
    lyricsEnabled = !lyricsEnabled;
    localStorage.setItem('lyricsEnabled', lyricsEnabled);

    const btn = document.getElementById('btn-toggle-lyrics');
    if (btn) {
        btn.style.color = lyricsEnabled ? 'var(--accent)' : 'var(--dim)';
        btn.innerText = lyricsEnabled ? 'subtitles' : 'subtitles_off';
    }

    if (lyricsEnabled) {
        lContent.innerHTML = '<p class="lyric-line" style="opacity: 1; filter:blur(0)">Waking up lyrics...</p>';
        if (typeof queue !== 'undefined' && queue.length > 0 && queue[curIdx]) {
            setTimeout(() => { getLyrics(queue[curIdx]); }, 50);
        } else {
            lContent.innerHTML = '<div style="padding:20px; text-align:center; color:var(--dim);">No song currently playing.</div>';
        }
    } else {
        lyrics = [];
        if (typeof resetCyberCompactState === 'function') resetCyberCompactState();
        lContent.innerHTML = `<div style="padding: 20px; color: var(--dim); text-align: center; margin-top: 50%; transform: translateY(-50%); font-size: 0.95rem;">Lyrics are disabled to save power.<br><span style="font-size: 0.8rem; opacity: 0.7;">Click the <span class="material-icons-round" style="font-size: 16px; vertical-align: middle;">subtitles_off</span> button to enable.</span></div>`;
    }
}

// ==========================================
// --- TOGGLE NO LYRICS (BLOCK FOR TRACK) ---
// ==========================================
function toggleNoLyrics() {
    const s = queue[curIdx];
    if (!s) return;
    const uid = getLyricTrackId(s);
    let block = localStorage.getItem('noLyr_' + uid);
    if (block) {
        localStorage.removeItem('noLyr_' + uid);
// ... rest of function ...
    } else {
        localStorage.setItem('noLyr_' + uid, "true");
// ...
        lyrics = [];
        if (typeof resetCyberCompactState === 'function') resetCyberCompactState();
        lContent.innerHTML = '<p class="lyric-line" style="opacity: 1; filter:blur(0)">Lyrics permanently disabled for this track.</p>';
    }
    updateToolIcons();
}

// ==========================================
// --- SYNC UI TOGGLE & HOLD CONTROLS ---
// ==========================================
function toggleSyncUI() {
    const ui = document.getElementById('sync-ui');
    ui.style.display = ui.style.display === 'flex' ? 'none' : 'flex';
    document.getElementById('btn-sync').classList.toggle('active');
}

let syncHoldInterval;

function startSync(val) {
    adjSync(val);
    syncHoldInterval = setInterval(() => { adjSync(val); }, 150);
}

function stopSync() {
    clearInterval(syncHoldInterval);
}

function manualSyncInput(val) {
    const s = queue[curIdx];
    if (!s) return;
    const uid = getLyricTrackId(s);
    
    let numericVal = parseFloat(val.replace(/[^\d.-]/g, ''));
    if (isNaN(numericVal)) {
        document.getElementById('sync-val').value = (songSyncOffset > 0 ? '+' : '') + songSyncOffset.toFixed(1) + 's';
        return;
    }
    songSyncOffset = numericVal;
    localStorage.setItem('sync_' + uid, songSyncOffset.toFixed(1));
    document.getElementById('sync-val').value = (songSyncOffset > 0 ? '+' : '') + songSyncOffset.toFixed(1) + 's';
    if (typeof showToast === 'function') showToast(`Sync offset saved: ${songSyncOffset.toFixed(1)}s`);
}

function adjSync(val) {
    const s = queue[curIdx];
    if (!s) return;
    const uid = getLyricTrackId(s);
    
    songSyncOffset += val;
    localStorage.setItem('sync_' + uid, songSyncOffset.toFixed(1));
    const input = document.getElementById('sync-val');
    if (input) {
        input.value = (songSyncOffset > 0 ? '+' : '') + songSyncOffset.toFixed(1) + 's';
    }
}

// ==========================================
// --- CLEAN TITLE HELPER ---
// ==========================================
function getCleanTitle(s) {
    return s.t.replace(/\(.*\)|\[.*\]|\{.*\}/g, '')
        .replace(/lyrical|audio|video|official/gi, '')
        .replace(/_/g, ' ')
        .trim();
}

// ==========================================
// --- AUTO-RETRY HELPER FOR TRANSIENT 5XX ---
// ==========================================
async function fetchLrcWithRetry(url, options, retries = 2, delayMs = 800) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const res = await fetch(url, options);
            if (![500, 502, 503, 504].includes(res.status) || attempt === retries) {
                return res;
            }
        } catch (err) {
            lastErr = err;
            if (attempt === retries) throw err;
        }
        await new Promise(r => setTimeout(r, delayMs * (attempt + 1)));
    }
    throw lastErr || new Error('Request failed');
}

// ==========================================
// --- FETCH LYRICS FROM LRCLIB ---
// ==========================================
async function getLyrics(s) {
    if (!lyricsEnabled) {
        lyrics = [];
        if (typeof resetCyberCompactState === 'function') resetCyberCompactState();
        lContent.innerHTML = `<div style="padding: 20px; color: var(--dim); text-align: center; margin-top: 50%; transform: translateY(-50%); font-size: 0.95rem;">Lyrics are disabled to save power.</div>`;
        return;
    }

    try {
        const cSongId = getLyricTrackId(s);

        lyrics = [];
        lyrIdx = -1;

        if (localStorage.getItem('noLyr_' + cSongId)) {
            if (typeof resetCyberCompactState === 'function') resetCyberCompactState();
            lContent.innerHTML = '<p class="lyric-line" style="opacity: 1; filter:blur(0)">Lyrics disabled for this track.</p>';
            return;
        }

        let cleanTitle = getCleanTitle(s);
        let lDir, lPath;

        // 1. Local Read
        if (!s.isOnline) {
            lDir = path.join(path.dirname(s.p), 'Lyrics');
            lPath = path.join(lDir, s.a + ' - ' + cleanTitle + '.lrc');
            if (fs.existsSync(lPath)) {
                show(fs.readFileSync(lPath, 'utf8'));
                return;
            }
        } else {
            const savedCustom = localStorage.getItem('lyric_custom_' + cSongId);
            if (savedCustom) { show(savedCustom); return; }
        }

        if (s.isOnline && localStorage.getItem('apiEmpty_' + cSongId)) {
            lContent.innerHTML = '<p class="lyric-line" style="opacity: 1; filter:blur(0)">No lyrics in database.</p>';
            return;
        }

        lContent.innerHTML = '<p class="lyric-line" style="opacity: 1; filter: blur(0px);">Searching the database...</p>';

        const headers = { 'User-Agent': 'ProMediaPlayer/1.0.0 (https://github.com/mahitmass/music_with_LYRICS)' };

        const cleanArtist = typeof cleanTopicText === 'function' ? cleanTopicText(s.a || '') : (s.a || '');
        const durationParam = audio.duration > 0 ? `&duration=${Math.round(audio.duration)}` : '';
        let res = await fetchLrcWithRetry(`https://lrclib.net/api/search?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}${durationParam}`, { headers });
        if (!queue[curIdx] || getLyricTrackId(queue[curIdx]) !== cSongId) return;

        if (res.status === 429 || res.status === 403) {
            lContent.innerHTML = '<p class="lyric-line" style="opacity:1; color:#ff4c4c;">API Cooldown. Waiting...</p>';
            return;
        }

        if (!res.ok) throw new Error(`API returned status ${res.status}`);

        let data = await res.json();
        if (!data || (!data[0]?.syncedLyrics && !data[0]?.plainLyrics)) {
            res = await fetchLrcWithRetry(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanArtist + ' ' + cleanTitle)}${durationParam}`, { headers });
            if (!queue[curIdx] || getLyricTrackId(queue[curIdx]) !== cSongId) return;
            if (res.ok) data = await res.json();
        }

        // Smart duration sorting
        if (data && Array.isArray(data) && audio.duration > 0) {
            const targetDur = audio.duration;
            data.sort((a, b) => {
                const diffA = a.duration ? Math.abs(a.duration - targetDur) : 9999;
                const diffB = b.duration ? Math.abs(b.duration - targetDur) : 9999;
                return diffA - diffB;
            });
        }

        let finalLyrics = null;
        if (data && data[0]) {
            finalLyrics = data[0].syncedLyrics || data[0].plainLyrics || null;
        }

        if (finalLyrics) {
            const nativeScriptRegex = /[\u0400-\u04FF\u0370-\u03FF\u0900-\u0DFF\u0600-\u06FF\u3000-\u9FFF\uAC00-\uD7AF]/;
            if (nativeScriptRegex.test(finalLyrics)) {
                lContent.innerHTML = '<p class="lyric-line" style="opacity: 1; filter: blur(0px);">Searching for Romanized version...</p>';
                let romRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanTitle + ' romanized')}`, { headers });
                if (romRes.ok) {
                    let romData = await romRes.json();
                    if (romData && romData[0]?.syncedLyrics && !nativeScriptRegex.test(romData[0].syncedLyrics)) {
                        finalLyrics = romData[0].syncedLyrics;
                    }
                }
            }
        }

        if (finalLyrics) {
            if (!s.isOnline) {
                if (!fs.existsSync(lDir)) fs.mkdirSync(lDir);
                fs.writeFileSync(lPath, finalLyrics);
            } else {
                localStorage.setItem('lyric_custom_' + cSongId, finalLyrics);
            }
            show(finalLyrics);
        } else {
            if (typeof resetCyberCompactState === 'function') resetCyberCompactState();
            lContent.innerHTML = `<p class="lyric-line" style="opacity: 1; filter: blur(0px);">No lyrics found in database.</p>`;
            if (s.isOnline) localStorage.setItem('apiEmpty_' + cSongId, "true");
        }

    } catch (e) {
        console.error("Lyric Fetch Error:", e);
        if (typeof resetCyberCompactState === 'function') resetCyberCompactState();
        lContent.innerHTML = `<p class="lyric-line" style="opacity: 1; filter:blur(0); color:#ff4c4c;">App Error: ${e.message}</p>`;
    }
}

// ==========================================
// --- SHOW / RENDER LYRICS ---
// ==========================================
function show(lrc) {
    lContent.innerHTML = '';
    lyrics = [];
    lyrIdx = -1;

    const reg = /\[(\d{2}):(\d{2}\.\d+)\]/;
    const isSynced = reg.test(lrc);

    lrc.split('\n').forEach(line => {
        if (isSynced) {
            const m = reg.exec(line);
            if (m) {
                const time = (parseInt(m[1]) * 60) + parseFloat(m[2]);
                const text = line.replace(reg, '').trim();
                if (text) {
                    lyrics.push({ time, text });
                    const p = document.createElement('p');
                    p.className = 'lyric-line';
                    p.innerText = text;
                    p.onclick = (e) => {
                        if (isEditing || window.isGrabbing) { e.stopPropagation(); return; }
                        audio.currentTime = Math.max(0, time - songSyncOffset);
                        if (audio.paused) audio.play();
                    };
                    lContent.appendChild(p);
                }
            }
        } else {
            const text = line.trim();
            if (text) {
                const p = document.createElement('p');
                p.className = 'lyric-line';
                p.style.cursor = 'default';
                p.style.opacity = '0.7';
                p.innerText = text;
                lContent.appendChild(p);
            }
        }
    });

    if (typeof syncCyberCompactForLyrics === 'function') syncCyberCompactForLyrics(7000);
}

// ==========================================
// --- EDIT MODE ---
// ==========================================
function toggleEditMode() {
    const btn = document.getElementById('btn-edit');

    if (!isEditing) {
        if (lyrics.length === 0) return;
        isEditing = true;
        if (!audio.paused) audio.pause();

        const lines = document.getElementsByClassName('lyric-line');
        Array.from(lines).forEach(line => {
            line.contentEditable = "true";
            line.style.borderBottom = "1px dashed rgba(255,255,255,0.3)";
            line.style.cursor = "text";
        });

        if (lyrIdx >= 0 && lines[lyrIdx]) lines[lyrIdx].focus();
        else if (lines.length > 0) lines[0].focus();

        btn.innerText = 'check_circle';
        btn.classList.add('active');
        btn.style.color = '#4cc2ff';
        btn.style.textShadow = '0 0 15px #4cc2ff';
    } else {
        isEditing = false;
        const lines = document.getElementsByClassName('lyric-line');
        let newLrc = "";

        Array.from(lines).forEach((line, i) => {
            line.contentEditable = "false";
            line.style.borderBottom = "none";
            line.style.cursor = "pointer";
            if (lyrics[i]) {
                let time = lyrics[i].time;
                let m = Math.floor(time / 60).toString().padStart(2, '0');
                let s = (time % 60).toFixed(2).padStart(5, '0');
                let text = line.innerText.replace(/\n/g, ' ').trim();
                newLrc += `[${m}:${s}] ${text}\n`;
            }
        });

        const s = queue[curIdx];

        if (!s.isOnline) {
            const lDir = path.join(path.dirname(s.p), 'Lyrics');
            if (!fs.existsSync(lDir)) fs.mkdirSync(lDir);
            const lPath = path.join(lDir, s.a + ' - ' + getCleanTitle(s) + '.lrc');
            fs.writeFileSync(lPath, newLrc);
        } else {
            localStorage.setItem('lyric_custom_' + getLyricTrackId(s), newLrc);
        }

        localStorage.removeItem('noLyr_' + getLyricTrackId(s));
        updateToolIcons();

        btn.innerText = 'edit';
        btn.classList.remove('active');
        btn.style.color = '';
        btn.style.textShadow = 'none';

        show(newLrc);
    }
}

// ==========================================
// --- RETRY UI (ALTERNATIVE LYRICS PICKER) ---
// ==========================================
// --- Smart Title Match Score (0-1) ---
function getTitleMatchScore(searchTitle, resultTitle) {
    const normalize = s => s.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
    const sTitle = normalize(searchTitle);
    const rTitle = normalize(resultTitle);
    
    // Perfect match
    if (sTitle === rTitle) return 1.0;
    
    // Check if the result title is exactly the search title (ignore extra words)
    const sWords = sTitle.split(/\s+/).filter(w => w.length > 0);
    const rWords = rTitle.split(/\s+/).filter(w => w.length > 0);
    
    // Penalize if result has way more words than the search
    // e.g. searching "Talk" should penalize "We Don't Talk Anymore" heavily
    if (rWords.length > sWords.length * 2) return 0.2;
    
    // Check how many search words appear in the result
    const matchCount = sWords.filter(w => rWords.includes(w)).length;
    const coverage = matchCount / sWords.length;
    
    // Extra penalty if result has many extra words not in the search
    const extraWords = rWords.length - matchCount;
    const extraPenalty = Math.max(0, 1 - (extraWords * 0.15));
    
    return coverage * extraPenalty;
}

// --- Smart Duration Score (0-1) ---
function getDurationScore(targetDuration, resultDuration) {
    if (!targetDuration || !resultDuration) return 0.5; // neutral if unknown
    const diff = Math.abs(targetDuration - resultDuration);
    if (diff <= 5) return 1.0;
    if (diff <= 15) return 0.8;
    if (diff <= 30) return 0.5;
    if (diff <= 60) return 0.2;
    return 0.05; // way off
}

// --- Render retry results into container ---
function renderRetryResults(results, container) {
    if (results.length === 0) {
        container.innerHTML = `<p style="padding:30px; color:var(--dim); text-align:center">No alternative lyrics found in database.</p>`;
        return;
    }

    let html = "";
    results.forEach((result, index) => {
        const isSynced = !!result.syncedLyrics;
        const label = isSynced ? "TIMED" : "TEXT ONLY";
        const labelColor = isSynced ? "var(--accent)" : "#888";
        const fullLrc = result.syncedLyrics || result.plainLyrics || "No text available.";
        let lines = fullLrc.split('\n');
        let plainLines = lines.map(l => l.replace(/\[\d{2}:\d{2}\.\d+\]/g, '').trim()).filter(l => l.length > 0);
        let previewText = plainLines.slice(0, 2).join('<br>') || "Instrumental or plain text.";
        const durText = result.duration ? `${Math.floor(result.duration / 60)}:${Math.floor(result.duration % 60).toString().padStart(2, '0')}` : '?:??';

        // Show match quality badge
        const scorePercent = result._matchScore !== undefined ? Math.round(result._matchScore * 100) : null;
        const scoreBadge = scorePercent !== null ? `<div style="font-size: 0.7rem; font-weight: 700; color: ${scorePercent >= 70 ? '#4caf50' : scorePercent >= 40 ? '#ff9800' : '#f44336'}; background: rgba(255,255,255,0.1); padding: 2px 6px; border-radius: 4px; white-space: nowrap;">⚡ ${scorePercent}%</div>` : '';

        html += `
        <div class="retry-item" onclick="openRetryPreview(${index})">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; padding-right:40px;">
               <div style="padding-right: 10px;">
                  <div style="color:white; font-size:1.1rem; font-weight:700;">${result.trackName}</div>
                  <div style="color:var(--dim); font-size:0.9rem; margin-bottom:5px">${result.artistName}</div>
               </div>
               <div style="display:flex; gap:8px; align-items:center; margin-top:3px;">
                  ${scoreBadge}
                  <div style="font-size: 0.7rem; font-weight: 700; color: #aaa; background: rgba(255,255,255,0.1); padding: 2px 6px; border-radius: 4px; white-space: nowrap;">⏱ ${durText}</div>
                  <div style="font-size: 0.7rem; font-weight: 900; color: ${labelColor}; border: 1px solid ${labelColor}; padding: 2px 6px; border-radius: 4px; letter-spacing: 1px; white-space: nowrap;">${label}</div>
               </div>
            </div>
            <div style="color:rgba(255,255,255,0.4); font-family:monospace; font-size:0.9rem; border-top:1px solid #222; padding-top:8px">${previewText}</div>
            <span class="material-icons-round retry-tick"
                  onclick="event.stopPropagation(); selectedRetryIndex=${index}; selectRetryLyrics();"
                  style="opacity:1; pointer-events:auto; cursor:pointer;"
                  title="Select this version">check_circle</span>
        </div>`;
    });

    container.innerHTML = html;
}

// --- Score and sort results ---
function scoreAndSortResults(data, searchTitle, targetDuration) {
    if (!data || !Array.isArray(data)) return [];
    
    return data.map(d => {
        const titleScore = getTitleMatchScore(searchTitle, d.trackName || '');
        const durScore = getDurationScore(targetDuration, d.duration);
        const timedBonus = d.syncedLyrics ? 0.1 : 0;
        d._matchScore = (titleScore * 0.55) + (durScore * 0.35) + timedBonus;
        return d;
    }).sort((a, b) => b._matchScore - a._matchScore);
}

async function triggerRetryUI() {
    if (!queue[curIdx]) return;
    document.body.classList.add('retry-mode');

    const container = document.getElementById('retry-results-container');
    container.innerHTML = `<div style="padding:50px; color:var(--accent); text-align:center; display:flex; gap:15px; align-items:center; justify-content:center"><span class="material-icons-round" style="animation: spin 1s linear infinite; font-size:32px">sync</span>Searching alternative synced lyrics...</div>`;

    const s = queue[curIdx];
    const cleanTitle = getCleanTitle(s);
    const artistName = typeof cleanTopicText === 'function' ? cleanTopicText(s.a || '') : (s.a || '');
    const headers = { 'User-Agent': 'music-player-mass/1.0.0 (https://github.com/mahitmass/music_with_LYRICS)' };
    const targetDur = audio.duration > 0 ? audio.duration : 0;

    // Pre-fill custom search bar
    const searchInput = document.getElementById('retry-custom-search');
    if (searchInput) searchInput.value = `${artistName} ${cleanTitle}`.trim();

    try {
        // Strategy 1: Exact match with track_name + artist_name (strict)
        let allResults = [];
        const exactRes = await fetchLrcWithRetry(`https://lrclib.net/api/search?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(artistName)}`, { headers });
        if (exactRes.ok) {
            const exactData = await exactRes.json();
            if (exactData && Array.isArray(exactData)) allResults.push(...exactData);
        }

        // Strategy 2: Broad q= search for additional results
        const broadQ = encodeURIComponent(`${artistName} ${cleanTitle}`);
        const broadRes = await fetchLrcWithRetry(`https://lrclib.net/api/search?q=${broadQ}`, { headers });
        if (broadRes.ok) {
            const broadData = await broadRes.json();
            if (broadData && Array.isArray(broadData)) {
                // Deduplicate by id
                const existingIds = new Set(allResults.map(r => r.id));
                broadData.forEach(d => { if (!existingIds.has(d.id)) allResults.push(d); });
            }
        }

        // Score and sort all results
        const scored = scoreAndSortResults(allResults, cleanTitle, targetDur);
        
        // Take top results: prioritize timed, then plain
        let timed = scored.filter(d => d.syncedLyrics);
        let plain = scored.filter(d => !d.syncedLyrics && d.plainLyrics);
        currentRetryData = [...timed.slice(0, 6), ...plain.slice(0, 3)];

        renderRetryResults(currentRetryData, container);

    } catch (e) {
        container.innerHTML = `<p style="padding:50px; color:#ff4c4c; text-align:center">App Error: ${e.message}</p>`;
    }
}

// --- Custom Search from Retry UI ---
async function retryCustomSearch() {
    const searchInput = document.getElementById('retry-custom-search');
    if (!searchInput || !searchInput.value.trim()) return;

    const container = document.getElementById('retry-results-container');
    container.innerHTML = `<div style="padding:50px; color:var(--accent); text-align:center; display:flex; gap:15px; align-items:center; justify-content:center"><span class="material-icons-round" style="animation: spin 1s linear infinite; font-size:32px">sync</span>Searching...</div>`;

    const customQuery = searchInput.value.trim();
    const headers = { 'User-Agent': 'music-player-mass/1.0.0 (https://github.com/mahitmass/music_with_LYRICS)' };
    const targetDur = audio.duration > 0 ? audio.duration : 0;

    try {
        const res = await fetchLrcWithRetry(`https://lrclib.net/api/search?q=${encodeURIComponent(customQuery)}`, { headers });
        if (!res.ok) throw new Error("Database offline");

        let data = await res.json();
        if (!data) data = [];

        // Score using the custom query as the title reference
        const scored = scoreAndSortResults(data, customQuery, targetDur);

        let timed = scored.filter(d => d.syncedLyrics);
        let plain = scored.filter(d => !d.syncedLyrics && d.plainLyrics);
        currentRetryData = [...timed.slice(0, 6), ...plain.slice(0, 3)];

        renderRetryResults(currentRetryData, container);

    } catch (e) {
        container.innerHTML = `<p style="padding:50px; color:#ff4c4c; text-align:center">Search Error: ${e.message}</p>`;
    }
}

function selectRetryLyrics() {
    if (selectedRetryIndex === null || !currentRetryData[selectedRetryIndex]) return;
    const result = currentRetryData[selectedRetryIndex];
    const finalLyrics = result.syncedLyrics || result.plainLyrics;
    const s = queue[curIdx];

    if (!finalLyrics) { alert("This version has no text at all. Cannot select."); return; }

    if (!s.isOnline) {
        const lDir = path.join(path.dirname(s.p), 'Lyrics');
        const lPath = path.join(lDir, s.a + ' - ' + getCleanTitle(s) + '.lrc');
        if (!fs.existsSync(lDir)) fs.mkdirSync(lDir);
        fs.writeFileSync(lPath, finalLyrics);
    } else {
        localStorage.setItem('lyric_custom_' + getLyricTrackId(s), finalLyrics);
    }

    show(finalLyrics);
    localStorage.removeItem('apiEmpty_' + getLyricTrackId(s));
    closeRetryPreview();
    exitRetryUI();
}

function exitRetryUI() {
    document.body.classList.remove('retry-mode');
}

function openRetryPreview(index) {
    selectedRetryIndex = index;
    const result = currentRetryData[index];
    const previewModal = document.getElementById('retry-preview-modal');
    const lyricContainer = document.getElementById('preview-full-lyrics');
    const fullLrc = result.syncedLyrics || result.plainLyrics || "No lyrics available.";
    lyricContainer.innerText = fullLrc;
    previewModal.classList.add('active');
}

function closeRetryPreview() {
    document.getElementById('retry-preview-modal').classList.remove('active');
}

// ==========================================
// --- SCROLL HANDLING FOR LYRICS VIEW ---
// ==========================================
function handleManualScroll(e) {
    if (typeof isEditing !== 'undefined' && isEditing) return;
    if (e && e.type === 'wheel' && Math.abs(e.deltaY) < 10) return;

    isUserScrolling = true;
    clearTimeout(lyricScrollTimeout);

    lyricScrollTimeout = setTimeout(() => {
        isUserScrolling = false;
        if (audio.paused) return;
        const ps = document.getElementsByClassName('lyric-line');
        const lView = document.getElementById('l-view');
        if (lView && typeof lyrIdx !== 'undefined' && lyrIdx >= 0 && ps[lyrIdx]) {
            lView.scrollTo({ top: ps[lyrIdx].offsetTop - (lView.clientHeight / 3.5), behavior: 'smooth' });
        }
    }, 2000);
}

// Attach scroll listeners once DOM is ready
window.addEventListener('load', () => {
    const lViewEl = document.getElementById('l-view');
    if (lViewEl) {
        lViewEl.addEventListener('wheel', handleManualScroll);
        lViewEl.addEventListener('touchmove', handleManualScroll);
        lViewEl.addEventListener('mousedown', handleManualScroll);
    }

    // Lyrics auto-sync failsafe — only fetch after audio physically starts
    let lastLyricFetchTrack = -1;
    const playerEl = document.getElementById('player');
    if (playerEl) {
        playerEl.addEventListener('playing', () => {
            if (lastLyricFetchTrack !== curIdx) {
                lastLyricFetchTrack = curIdx;
                if (typeof getLyrics === 'function' && queue[curIdx]) {
                    getLyrics(queue[curIdx]);
                }
            }
        });
    }
});

// ==========================================
// --- UPDATE TOOL ICONS (SYNC + BLOCK) ---
// ==========================================
// ==========================================
// --- UPDATE TOOL ICONS (SYNC + BLOCK) ---
// ==========================================
function updateToolIcons() {
    const s = typeof queue !== 'undefined' ? queue[curIdx] : null;
    if (!s) return;
    const uid = getLyricTrackId(s);
    
    const isBlocked = localStorage.getItem('noLyr_' + uid);
    document.getElementById('btn-nolyrics').classList.toggle('active', !!isBlocked);
    document.getElementById('btn-nolyrics').style.color = isBlocked ? '#ff4c4c' : '';

    songSyncOffset = parseFloat(localStorage.getItem('sync_' + uid)) || 0;
    document.getElementById('sync-val').value = (songSyncOffset > 0 ? '+' : '') + songSyncOffset.toFixed(1) + 's';
}

//yo