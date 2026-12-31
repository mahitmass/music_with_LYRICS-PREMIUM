// ==========================================
// --- RENDERER.JS ---
// Core: Globals, playback engine, search, drag/drop,
//       file handling, keyboard shortcuts, state save/restore
//
// LOAD ORDER in index.html (before this file):
//   <script src="lyrics.js"></script>
//   <script src="playlist.js"></script>
//   <script src="ui.js"></script>
//   <script src="renderer.js"></script>
// ==========================================

// ==========================================
// --- BRIDGE FIX ---
// ==========================================
window.openSearchMenu = function (e) { e.preventDefault(); };

// ==========================================
// --- GLOBAL STATE ---
// ==========================================
let lyricsEnabled = localStorage.getItem('lyricsEnabled') !== 'false';
const { webUtils, ipcRenderer } = require('electron');
let ytStreamPort = null;
ipcRenderer.invoke('get-yt-stream-port').then(p => { ytStreamPort = p; });
const fs = require('fs');
const path = require('path');

let queue = [], curIdx = 0, lyrics = [], lyrIdx = -1;
let mainQueue = [], mainIdx = 0;
let plQueue = [], plIdx = 0;
let activeQMode = 'main';
let draggedIdx = null;
let currentListenSession = null;
let currentSongId = "";
let songSyncOffset = 0;
let isEditing = false;
let isUserScrolling = false;
let lyricScrollTimeout;
let hasAutoSwitchedToImmersive = false;
let isCircuitBreakerActive = false;
let lastPreloadedIdx = -1;
let swipeCooldown = false;
let offlineSavedTime = 0;
let isWaitingForNetwork = false;
let wasPlayingBeforeOffline = false;
let pendingResumeTime = 0;
let pendingResumeSongKey = null;
let lastSavedTrackKey = null;
let lastSavedTrackTime = 0;
let lastPosSaveAt = 0;

window.cleanTopicText = function (str) {
    if (!str || typeof str !== 'string') return str || '';
    return str
        .replace(/\s*[-–—•·|]\s*topic\b/gi, '')
        .replace(/^\s*topic\s*[-–—•·|]\s*/i, '')
        .replace(/\s*\(\s*topic\s*\)/gi, '')
        .replace(/\s*\[\s*topic\s*\]/gi, '')
        .replace(/\s*,\s*,/g, ',')
        .replace(/^\s*,\s*|\s*,\s*$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
};

function updateOSSessionMetadata(s) {
    if (!('mediaSession' in navigator) || !s) return;
    navigator.mediaSession.metadata = new MediaMetadata({
        title: cleanTopicText(s.t) || 'Unknown',
        artist: cleanTopicText(s.a) || 'Unknown Artist',
        artwork: s.cover && s.cover.startsWith('http') ? [{ src: s.cover, sizes: '512x512', type: 'image/jpeg' }] : []
    });
}

function pickBestYTMusicMatch(results, targetTitle, targetArtist) {
    if (!Array.isArray(results) || results.length === 0) return null;
    const stripFeat = (str) => (str || '')
        .replace(/\(?\s*\b(?:feat|ft|featuring)\.?\s+[^)\]]*\)?/gi, ' ')
        .replace(/\[\s*\b(?:feat|ft|featuring)\.?\s+[^\]]*\]/gi, ' ');
    const norm = (str) => stripFeat(typeof cleanTopicText === 'function' ? cleanTopicText(str || '') : (str || ''))
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const tNorm = norm(targetTitle);
    const aNorm = (typeof cleanTopicText === 'function' ? cleanTopicText((targetArtist || '').split(',')[0]) : (targetArtist || '').split(',')[0])
        .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const tTokens = tNorm.split(' ').filter(Boolean);
    const tTokenSet = new Set(tTokens);

    const candidates = results.filter(item => {
        const id = item.videoId || (item.id && typeof item.id === 'string' ? item.id : null);
        return id && !sessionStorage.getItem(id + '_failed');
    });
    if (candidates.length === 0) return null;

    let best = candidates[0];
    let bestScore = -1e9;
    for (const item of candidates) {
        const iTitle = norm(item.name || item.title || '');
        const iArtist = (typeof cleanTopicText === 'function' ? cleanTopicText(item.artist?.name || (Array.isArray(item.artists) ? item.artists.map(a => a.name).join(' ') : '')) : (item.artist?.name || ''))
            .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        let score = 0;

        if (item.type === 'SONG') score += 40;

        if (iTitle && tNorm && iTitle === tNorm) {
            score += 200;
        } else if (iTitle && tNorm && iTitle.includes(tNorm)) {
            const extraTokens = iTitle.split(' ').filter(tok => tok && !tTokenSet.has(tok));
            score += 120 - extraTokens.length * 15;
        } else if (iTitle && tNorm && tNorm.includes(iTitle)) {
            score += 70;
        } else if (tTokens.length > 0 && iTitle) {
            const iTokenSet = new Set(iTitle.split(' ').filter(Boolean));
            const overlap = tTokens.filter(tok => iTokenSet.has(tok)).length;
            score += overlap > 0 ? Math.round(60 * (overlap / tTokens.length)) : -200;
        }

        if (aNorm && iArtist && (iArtist === aNorm || iArtist.includes(aNorm) || aNorm.includes(iArtist))) {
            score += 80;
        } else if (aNorm && iArtist) {
            // Penalize completely wrong artists so a failed primary track never swaps to another artist's song
            score -= 180;
        }

        if (score > bestScore) {
            bestScore = score;
            best = item;
        }
    }
    // Reject wrong-artist fallbacks when target artist was provided and no candidate matched it
    if (aNorm && bestScore < 60) return null;
    return best;
}

function getResumeSongKey(s) {
    if (!s) return null;
    if (s.ytId) return 'yt::' + s.ytId;
    if (s.isOnline) return 'on::' + ((s.t || '').trim().toLowerCase()) + '::' + ((s.a || '').trim().toLowerCase());
    return 'loc::' + (s.p || '');
}

function saveResumePosition(s, t, force = false) {
    if (!s || typeof t !== 'number' || !isFinite(t) || t < 0) return;
    const key = getResumeSongKey(s);
    if (!key) return;
    const now = Date.now();
    if (!force && key === lastSavedTrackKey && now - lastPosSaveAt < 900) return;
    lastSavedTrackKey = key;
    lastSavedTrackTime = t;
    lastPosSaveAt = now;
    try { localStorage.setItem('savedPlaybackPos', JSON.stringify({ key, time: t })); } catch (e) {}
}

function getSavedResumeTime(s) {
    if (!s) return 0;
    const key = getResumeSongKey(s);
    if (pendingResumeSongKey === key && pendingResumeTime > 0) return pendingResumeTime;
    if (lastSavedTrackKey === key && lastSavedTrackTime > 0) return lastSavedTrackTime;
    try {
        const stored = JSON.parse(localStorage.getItem('savedPlaybackPos') || 'null');
        if (stored && stored.key === key && stored.time > 0) return stored.time;
    } catch (e) {}
    return 0;
}

function armResumeForCurrentSong(s, t) {
    if (!s || !(t > 0.5)) return;
    pendingResumeSongKey = getResumeSongKey(s);
    pendingResumeTime = t;
    saveResumePosition(s, t, true);
}

function isSongSleepCached(s) {
    if (!s || !s.isOnline || !window.sleepCachedPaths) return false;
    const key = s.ytId || `${(s.t || '').trim().toLowerCase()}::${(s.a || '').trim().toLowerCase()}`;
    const p = window.sleepCachedPaths[key];
    if (!p) return false;
    try { return fs.existsSync(p); } catch (e) { return false; }
}

function hasBufferedAhead(audioEl, seconds = 1.5) {
    if (!audioEl || !audioEl.buffered) return false;
    const ct = audioEl.currentTime || 0;
    for (let i = 0; i < audioEl.buffered.length; i++) {
        if (audioEl.buffered.start(i) <= ct + 0.5 && audioEl.buffered.end(i) > ct + seconds) {
            return true;
        }
    }
    return false;
}

// ==========================================
// --- API CONFIG ---
// ==========================================
const PRIMARY_API = 'https://saavn.sumit.co/api';
const FALLBACK_API = 'https://jiosaavn-api-v3.vercel.app/api';
const YOUTUBE_API_KEY = "AIzaSyBdRzlUo8JQ_fsrlY3SokFfhwYYW1kKrv8";
const INVALID_ARTISTS = new Set(['', 'unknown', 'unknown artist']);
const VARIANT_TERMS = ['sped up', 'spedup', 'slowed', 'reverb', 'remix', 'lofi', 'lo-fi', 'nightcore'];
const TIME_BUCKETS = ['Morning', 'Afternoon', 'Evening', 'Late Night'];


// ==========================================
// --- AI USER MODEL (shared with playlist.js) ---
// ==========================================
let lastAddedOnlineArt = null;
window.isOnlineMode = localStorage.getItem('isOnlineMode') === 'true';

// ==========================================
// --- DOM REFS ---
// ==========================================
const audio = document.getElementById('player');
const lContent = document.getElementById('l-content');
const lView = document.getElementById('l-view');
const volSlider = document.getElementById('vol');

// ==========================================
// --- UTILITY FUNCTIONS ---
// ==========================================
function normalizeSaavnUrl(url) {
    if (!url) return '';
    return url.replace('aac.saavncdn.com', 'c.saavncdn.com');
}

function pickBestSaavnDownload(downloadUrlArray) {
    if (!Array.isArray(downloadUrlArray) || downloadUrlArray.length === 0) return '';
    const preferred =
        downloadUrlArray.find(u => u.quality === '160kbps') ||
        downloadUrlArray.find(u => u.quality === '320kbps') ||
        downloadUrlArray[downloadUrlArray.length - 1];
    return normalizeSaavnUrl(preferred?.url || '');
}

async function fetchWithFallback(endpoint) {
    try {
        let res = await fetch(`${PRIMARY_API}${endpoint}`);
        if (res.status === 429 || !res.ok) throw new Error("Primary API Failed or Rate Limited");
        return res;
    } catch (e) {
        console.warn(`Primary API Error: ${e.message}. Falling back to secondary...`);
        try {
            let fallbackRes = await fetch(`${FALLBACK_API}${endpoint}`);
            if (!fallbackRes.ok) throw new Error("Fallback also failed");
            return fallbackRes;
        } catch (fallbackError) {
            console.error("TOTAL NETWORK FAILURE:", fallbackError);
            throw fallbackError;
        }
    }
}

function decodeHtmlText(value) {
    return (value || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
}

function sanitizeArtistName(artist) {
    const value = (artist || '').trim();
    return INVALID_ARTISTS.has(value.toLowerCase()) ? '' : value;
}

function isKnownArtist(artist) { return !!sanitizeArtistName(artist); }

function normalizeMatchString(value) {
    return decodeHtmlText(value)
        .toLowerCase()
        .replace(/[()[\]{}]/g, ' ')
        // 🔥 The 'gu' flag and \p{L} let all foreign languages pass through the search index!
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function tokenizeMatchString(value) {
    return normalizeMatchString(value).split(' ').filter(Boolean);
}

function containsVariantTerm(value) {
    const text = normalizeMatchString(value);
    return VARIANT_TERMS.some(term => text.includes(term.replace(/[^a-z0-9\s]/g, ' ').trim()));
}

function tokenSimilarity(a, b) {
    const aTokens = new Set(tokenizeMatchString(a));
    const bTokens = new Set(tokenizeMatchString(b));
    if (aTokens.size === 0 || bTokens.size === 0) return 0;
    let overlap = 0;
    aTokens.forEach(token => { if (bTokens.has(token)) overlap++; });
    return overlap / Math.max(aTokens.size, bTokens.size);
}

function getSongArtist(song) {
    return decodeHtmlText(song?.artists?.primary?.[0]?.name || song?.artists?.[0]?.name || song?.primaryArtists || '');
}

function scoreApiSongMatch(apiSong, sourceTitle, sourceArtist = '') {
    const resultTitle = decodeHtmlText(apiSong?.name || apiSong?.title || '');
    const resultArtist = getSongArtist(apiSong);
    const titleSimilarity = tokenSimilarity(sourceTitle, resultTitle);
    const artistSimilarity = isKnownArtist(sourceArtist) ? tokenSimilarity(sourceArtist, resultArtist) : 0;
    const queryHasVariant = containsVariantTerm(sourceTitle);
    const resultHasVariant = containsVariantTerm(resultTitle);
    const sameTitleBias = normalizeMatchString(resultTitle).includes(normalizeMatchString(sourceTitle)) ? 15 : 0;
    const artistBias = artistSimilarity * 35;
    const titleBias = titleSimilarity * 100;
    const variantPenalty = resultHasVariant && !queryHasVariant ? 150 : 0;
    return titleBias + artistBias + sameTitleBias - variantPenalty;
}

function pickBestApiMatch(results, sourceTitle, sourceArtist = '') {
    if (!Array.isArray(results) || results.length === 0) return null;
    const ranked = results
        .filter(song => Array.isArray(song?.downloadUrl) && song.downloadUrl.length > 0)
        // 🔥 THE FIX: Block clips shorter than 50 seconds!
        .filter(song => !song.duration || parseInt(song.duration) >= 50)
        .map(song => ({ song, score: scoreApiSongMatch(song, sourceTitle, sourceArtist) }))
        .sort((a, b) => b.score - a.score);
    return ranked[0]?.song || null;
}

function getWorkingUrl(downloadUrlArr) {
    if (!downloadUrlArr || !Array.isArray(downloadUrlArr)) return "";
    const order = ['320kbps', '160kbps', '96kbps', '48kbps'];
    for (let q of order) {
        const found = downloadUrlArr.find(x => x.quality === q);
        if (found && found.url) return found.url;
    }
    return downloadUrlArr[0]?.url || "";
}

// ==========================================
// --- SAVE / RESTORE STATE ---
// ==========================================
function saveState() {
    // Strip huge base64 cover art from local songs before saving to prevent
    // localStorage quota overflow (5MB limit). Only URL-based covers (online songs) are kept.
    const stripped = queue.map(s => {
        if (s.cover && s.cover.startsWith('data:')) {
            const copy = Object.assign({}, s);
            delete copy.cover;
            return copy;
        }
        return s;
    });
    try {
        localStorage.setItem('playerQueue', JSON.stringify(stripped));
        localStorage.setItem('playerIdx', curIdx);
    } catch (e) {
        // If quota is STILL exceeded (extremely large queue), try saving just the index
        console.warn('saveState: localStorage quota exceeded, saving index only', e);
        try { localStorage.setItem('playerIdx', curIdx); } catch (e2) { }
    }
    if (typeof activeQMode !== 'undefined') {
        try {
            const strippedMain = mainQueue.map(s => {
                if (s.cover && s.cover.startsWith('data:')) {
                    const copy = Object.assign({}, s);
                    delete copy.cover;
                    return copy;
                }
                return s;
            });
            const strippedPl = plQueue.map(s => {
                if (s.cover && s.cover.startsWith('data:')) {
                    const copy = Object.assign({}, s);
                    delete copy.cover;
                    return copy;
                }
                return s;
            });
            localStorage.setItem('activeQMode', activeQMode);
            localStorage.setItem('mainQueue', JSON.stringify(strippedMain));
            localStorage.setItem('mainIdx', mainIdx);
            localStorage.setItem('plQueue', JSON.stringify(strippedPl));
            localStorage.setItem('plIdx', plIdx);
        } catch (e) {
            console.warn('saveState: could not save dual queue state', e);
        }
    }
}

function updateToolIcons() {
    const isBlocked = localStorage.getItem('noLyr_' + currentSongId);
    document.getElementById('btn-nolyrics').classList.toggle('active', !!isBlocked);
    document.getElementById('btn-nolyrics').style.color = isBlocked ? '#ff4c4c' : '';
    songSyncOffset = parseFloat(localStorage.getItem('sync_' + currentSongId)) || 0;
    document.getElementById('sync-val').value = (songSyncOffset > 0 ? '+' : '') + songSyncOffset.toFixed(1) + 's';
}

// ==========================================
// --- APP STARTUP ---
// ==========================================
window.addEventListener('load', () => {
    const btn = document.getElementById('btn-toggle-lyrics');
    document.body.classList.add('home-mode');

    if (btn) {
        btn.style.color = lyricsEnabled ? 'var(--accent)' : 'var(--dim)';
        btn.innerText = lyricsEnabled ? 'subtitles' : 'subtitles_off';
    }

    // Safely load and convert the saved volume to a true decimal
    let savedVol = localStorage.getItem('playerVol');
    if (savedVol !== null) {
        audio.volume = parseFloat(savedVol);
        if (volSlider) volSlider.value = audio.volume;
    } else {
        audio.volume = 1;
        if (volSlider) volSlider.value = 1;
    }

    // Restore dual queue
    const savedMode = localStorage.getItem('activeQMode');
    if (savedMode) {
        activeQMode = savedMode;
        mainQueue = JSON.parse(localStorage.getItem('mainQueue') || '[]');
        mainIdx = parseInt(localStorage.getItem('mainIdx')) || 0;
        plQueue = JSON.parse(localStorage.getItem('plQueue') || '[]');
        plIdx = parseInt(localStorage.getItem('plIdx')) || 0;
        const btnMain = document.getElementById('btn-q-main');
        const btnPl = document.getElementById('btn-q-pl');
        if (btnMain) btnMain.classList.toggle('active', activeQMode === 'main');
        if (btnPl) btnPl.classList.toggle('active', activeQMode === 'playlist');
    }

    // Restore queue
    const savedQueue = localStorage.getItem('playerQueue');
    if (savedQueue) {
        queue = JSON.parse(savedQueue);
        curIdx = parseInt(localStorage.getItem('playerIdx')) || 0;
        draw();
        if (queue.length > 0) {
            const s = queue[curIdx];
            document.getElementById('cur-t').innerText = s.t;
            document.getElementById('cur-a').innerText = s.a;
            currentSongId = s.isOnline ? s.t + "::" + s.a : s.p;
            updateToolIcons();
            if (s.isOnline) {
                if (!s.ytId) audio.src = s.p;
                if (s.cover) {
                    document.getElementById('album-cover').src = s.cover;
                    document.getElementById('album-cover').style.display = "block";
                    document.getElementById('bg-blur').style.backgroundImage = `url(${s.cover})`;
                } else { fallbackArt(s.t || 'Unknown'); }
            } else {
                audio.src = encodeURI(`file://${s.p.replace(/\\/g, '/')}`);
                extractAlbumArt(s);
            }
            getLyrics(s);
            scrollToCurrentSong();
        }
    }

    if (typeof preloadSidebarPlaylistNames === 'function') preloadSidebarPlaylistNames();
    if (typeof loadHomepage === 'function') loadHomepage();
});

// ==========================================
// --- DELAYED STARTUP (500ms) ---
// ==========================================
setTimeout(() => {
    try {
        if (queue.length === 0) {
            const savedQ = localStorage.getItem('queue') || localStorage.getItem('savedQueue');
            if (savedQ) {
                queue = JSON.parse(savedQ);
                if (typeof mainQueue !== 'undefined') mainQueue = [...queue];
                if (typeof draw === 'function') draw();
            }
        }
    } catch (e) { console.error("Queue recovery failed"); }
    if (typeof loadHomepage === 'function') loadHomepage();
    if (typeof renderSidebarPlaylists === 'function') renderSidebarPlaylists();
}, 500);

// ==========================================
// --- EXTERNAL FILE HANDLER & AUTO-UPDATER ---
// ==========================================
ipcRenderer.on('open-external-file', (event, filePath) => {
    const baseName = path.basename(filePath, '.mp3');
    let artist = "Unknown Artist", title = baseName;
    const dashIndex = baseName.indexOf('-');
    if (dashIndex !== -1) { artist = baseName.substring(0, dashIndex).trim(); title = baseName.substring(dashIndex + 1).trim(); }
    if (queue.length === 0) {
        queue.push({ t: title, a: artist, p: filePath });
        draw(); saveState(); play(0);
    } else {
        queue.splice(curIdx + 1, 0, { t: title, a: artist, p: filePath });
        draw(); saveState(); play(curIdx + 1);
    }
});

// 🔥 NEW: Auto-Updater Toast Notifications
ipcRenderer.on('update-status', (event, message) => {
    if (typeof showToast === 'function') {
        showToast(`🚀 ${message}`);
    } else {
        console.log(message);
    }
});

// Download progress
let lastDownloadToast = 0;
let ytBotCooldownActiveUntil = 0;
ipcRenderer.on('yt-bot-cooldown', () => {
    ytBotCooldownActiveUntil = Date.now() + 20000;
    const playerEl = document.getElementById('player');
    if (playerEl) playerEl.pause();
    if (typeof showToast === 'function') {
        showToast('⏸ YouTube cooldown — paused to avoid spamming requests. Wait a few min or switch Wi-Fi/hotspot.');
    }
});

ipcRenderer.on('download-progress', (event, percent) => {
    if (typeof showToast === 'function' && Date.now() - lastDownloadToast > 1000) {
        showToast(`Downloading: ${percent}%`);
        lastDownloadToast = Date.now();
    }
});

ipcRenderer.on('download-status', (event, msg) => {
    if (typeof showToast === 'function') {
        showToast(msg);
    }
});

// ==========================================
// --- VOLUME CONTROL & MUTE ---
// ==========================================
let lastUnmutedVolume = 1; // Remembers volume before muting

// Update icon visually based on volume level
function updateVolumeIcon(vol) {
    const volIcon = document.getElementById('vol-icon');
    if (!volIcon) return;
    if (vol === 0) volIcon.innerText = 'volume_off';
    else if (vol < 0.5) volIcon.innerText = 'volume_down';
    else volIcon.innerText = 'volume_up';
}

// Handle manual slider drag
if (volSlider) {
    volSlider.oninput = () => {
        const newVol = parseFloat(volSlider.value);
        audio.volume = newVol;
        localStorage.setItem('playerVol', newVol);
        updateVolumeIcon(newVol);
        if (newVol > 0) lastUnmutedVolume = newVol; // Track for unmuting later
    };
}

// Handle clicking the icon to Mute/Unmute
window.toggleMute = function () {
    if (audio.volume > 0) {
        // Mute it
        lastUnmutedVolume = audio.volume;
        audio.volume = 0;
        if (volSlider) volSlider.value = 0;
        localStorage.setItem('playerVol', 0);
        updateVolumeIcon(0);
    } else {
        // Unmute it back to where it was
        const restoreVol = lastUnmutedVolume > 0 ? lastUnmutedVolume : 1;
        audio.volume = restoreVol;
        if (volSlider) volSlider.value = restoreVol;
        localStorage.setItem('playerVol', restoreVol);
        updateVolumeIcon(restoreVol);
    }
};

// 🔥 Make sure the icon matches the saved volume right when the app boots up!
window.addEventListener('load', () => {
    let savedVol = localStorage.getItem('playerVol');
    if (savedVol !== null) {
        updateVolumeIcon(parseFloat(savedVol));
        if (parseFloat(savedVol) > 0) lastUnmutedVolume = parseFloat(savedVol);
    }
});

// ==========================================
// --- QUEUE MANAGEMENT ---
// ==========================================
function clearQueue(type) {
    if (queue.length === 0) return;
    if (type === 'all') { const curr = queue[curIdx]; queue = [curr]; curIdx = 0; }
    else if (type === 'recents') { queue.splice(0, curIdx); curIdx = 0; }
    draw(); saveState();
}

function shuffleRemaining() {
    if (queue.length <= curIdx + 1) return;
    const remaining = queue.slice(curIdx + 1);
    for (let i = remaining.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
    }
    queue = [...queue.slice(0, curIdx + 1), ...remaining];
    draw(); saveState();
    showToast("Queue shuffled");
}

// ==========================================
// --- CORE PLAYBACK ENGINE ---
// ==========================================
function safePlay(url) {
    const audio = document.getElementById('player');
    const curSong = typeof queue !== 'undefined' ? queue[curIdx] : null;
    const targetKey = getResumeSongKey(curSong);
    const shouldResume = curSong && pendingResumeSongKey === targetKey && pendingResumeTime > 0.5;
    const resumeAt = shouldResume ? pendingResumeTime : 0;

    audio.pause();
    audio.removeAttribute('src');
    if (!url || url.trim() === '') return false;
    audio.preload = "auto";
    audio.src = url;
    audio.load();

    if (shouldResume) {
        const fmt = sec => `${Math.floor(sec / 60)}:${Math.floor(sec % 60).toString().padStart(2, '0')}`;
        const cTimeEl = document.getElementById('c-time');
        if (cTimeEl) cTimeEl.innerText = fmt(resumeAt);

        const applySeek = () => {
            if (pendingResumeSongKey !== targetKey || pendingResumeTime <= 0.5) return;
            const maxSeek = audio.duration && isFinite(audio.duration) ? Math.max(0, audio.duration - 0.5) : resumeAt;
            const clamped = Math.min(resumeAt, maxSeek);
            try { audio.currentTime = clamped; } catch (e) {}
            pendingResumeTime = 0;
            pendingResumeSongKey = null;
        };
        const onReady = () => {
            applySeek();
            audio.removeEventListener('loadedmetadata', onReady);
            audio.removeEventListener('canplay', onReady);
        };
        audio.addEventListener('loadedmetadata', onReady);
        audio.addEventListener('canplay', onReady);
    }

    let playPromise = audio.play();
    if (playPromise !== undefined) {
        playPromise.catch(e => { console.warn("Playback interrupted (safe to ignore if rapidly skipping)"); });
    }
    return true;
}

function tryPlayWithRetry(song, attempt) {
    if (isCircuitBreakerActive) return;
    const audio = document.getElementById('player');
    if (attempt > 1) {
        console.error("All retries failed");
        showToast("❌ Network Error. Pausing playback to prevent spam.");
        isCircuitBreakerActive = true;
        setTimeout(() => { isCircuitBreakerActive = false; }, 5000);
        return;
    }
    const playAttempt = safePlay(song.p);
    if (!playAttempt) { audio.dispatchEvent(new Event('error')); return; }
    audio.onerror = async () => {
        if (!navigator.onLine) {
            console.warn("Saavn Audio failed because Wi-Fi disconnected. Blocking skip.");
            const savedT = audio.currentTime > 0.5 ? audio.currentTime : getSavedResumeTime(song);
            isWaitingForNetwork = true;
            offlineSavedTime = savedT;
            armResumeForCurrentSong(song, savedT);
            wasPlayingBeforeOffline = true;
            if (typeof showToast === 'function') showToast("📡 Offline. Waiting for connection...");
            return; // <--- EXIT IMMEDIATELY, DO NOT SKIP!
        }
        const savedRetryT = audio.currentTime > 0.5 ? audio.currentTime : getSavedResumeTime(song);
        armResumeForCurrentSong(song, savedRetryT);
        if (isCircuitBreakerActive) return;
        console.log("Stream failed, Retrying... Attempt:", attempt + 1);
        try {
            let res = await fetchWithFallback(`/search/songs?query=${encodeURIComponent(song.t + " " + song.a)}&limit=1`);
            let json = await res.json();
            const results = json.data?.results || json.data?.songs?.results || [];
            let newSong = pickBestApiMatch(results, song.t, song.a);
            let newUrl = getWorkingUrl(newSong?.downloadUrl);
            if (newUrl) {
                song.p = newUrl;
                song.isJioSaavnFallback = true; // 🔥 Mark as a bad fallback

                // 🔥 NEW: Save exact API metadata for the lyrics engine
                song.apiT = decodeHtmlText(newSong?.name || newSong?.title || '');
                song.apiA = getSongArtist(newSong);

                // We REMOVED saveState() here so it doesn't remember this URL!
                tryPlayWithRetry(song, attempt + 1);
            } else { throw new Error("No URL found in fallback"); }
        } catch (e) {
            console.error("Retry completely failed:", e);
            showToast("❌ Track unavailable right now.");
            isCircuitBreakerActive = true;
            setTimeout(() => {
                isCircuitBreakerActive = false;
                if (typeof playNext === 'function') playNext();
            }, 3000);
        }
    };
}

function play(i) {
    if (i < 0 || i >= queue.length) return;
    if (queue[i].isJioSaavnFallback) {
        queue[i].p = '';
        queue[i].needsAudioStream = true;
        queue[i].isJioSaavnFallback = false;
    }
    const nextSong = queue[i];
    if (typeof currentListenSession !== 'undefined' && currentListenSession && currentListenSession.key !== getSongModelKey(nextSong)) {
        if (typeof finalizeListeningSession === 'function') finalizeListeningSession('switch');
    }

    curIdx = i;
    const s = queue[i];

    const isSearchingStream = s.isOnline && !s.ytId && s.needsAudioStream && !s.p;
    if (!isSearchingStream && typeof addToHistory === 'function') addToHistory(s);

    document.getElementById('cur-t').innerText = cleanTopicText(s.t);
    document.getElementById('cur-a').innerText = cleanTopicText(s.a);

    // Wake visualizer on every new song
    isDrawingWaveform = false;
    if (typeof initRealVisualizer === 'function') initRealVisualizer();

    currentSongId = s.isOnline ? s.t + "::" + s.a : s.p;
    if (typeof updateToolIcons === 'function') updateToolIcons();
    draw();
    saveState();
    if (typeof scrollToCurrentSong === 'function') scrollToCurrentSong();

    if (s.isOnline) {
        const coverEl = document.getElementById('album-cover');
        if (s.cover) {
            coverEl.src = s.cover;
            coverEl.style.display = "block";
            document.getElementById('bg-blur').style.backgroundImage = `url(${s.cover})`;
        } else {
            if (typeof fallbackArt === 'function') fallbackArt(s.t || 'Unknown');
        }

        // ── SLEEP TIMER OFFLINE CACHE CHECK (for non-YT online URLs too!) ──
        const sleepKey = s.ytId || (s.isOnline ? `${(s.t || '').trim().toLowerCase()}::${(s.a || '').trim().toLowerCase()}` : null);
        const sleepCachedFile = sleepKey && window.sleepCachedPaths ? window.sleepCachedPaths[sleepKey] : null;
        if (!s.ytId && sleepCachedFile && fs.existsSync(sleepCachedFile)) {
            const localAudio = document.getElementById('player');
            if (localAudio) { localAudio.pause(); localAudio.removeAttribute('src'); }
            if (typeof showToast === 'function') showToast(`▶ ${cleanTopicText(s.t)} (offline cache)`);
            safePlay(encodeURI(`file://${sleepCachedFile.replace(/\\/g, '/')}`).replace(/#/g, '%23').replace(/\?/g, '%3F'));
            updateOSSessionMetadata(s);
            if (typeof getLyrics === 'function') getLyrics(s);
            if (typeof startListeningSession === 'function') startListeningSession(s);
            return;
        }

        // 🔥 YOUTUBE: Direct stream via internal Node server!
        if (s.ytId) {
            const localAudio = document.getElementById('player');
            if (localAudio) { localAudio.pause(); localAudio.removeAttribute('src'); }
            if (typeof showToast === 'function') showToast(`▶ ${s.t}`);

            s.needsAudioStream = false;
            if (typeof saveState === 'function') saveState();

            const playYT = (port) => {
                s.p = `http://127.0.0.1:${port}/${encodeURIComponent(s.ytId)}`;
                localAudio.preload = "auto";

                // 🔥 NEW: EMERGENCY CRASH RECOVERY
                // If YouTube kills the stream (age-restricted/blocked), automatically search for an alternative!
                const recoveryKey = s.ytId + '_failed';
                localAudio.onerror = () => {
                    const savedT = localAudio.currentTime > 0.5 ? localAudio.currentTime : getSavedResumeTime(s);
                    if (Date.now() < ytBotCooldownActiveUntil) {
                        armResumeForCurrentSong(s, savedT);
                        return; // Stop skipping/searching while YouTube is cooling down!
                    }
                    if (!navigator.onLine) {
                        if (hasBufferedAhead(localAudio, 1.0)) return;
                        console.warn("YouTube stream failed because Wi-Fi disconnected. Blocking skip.");
                        isWaitingForNetwork = true;
                        offlineSavedTime = savedT;
                        armResumeForCurrentSong(s, savedT);
                        wasPlayingBeforeOffline = true;
                        if (typeof showToast === 'function') showToast("📡 Offline. Waiting for connection...");
                        return; // <--- EXIT IMMEDIATELY, DO NOT SKIP!
                    }
                    // Preserve exact timestamp across 4hr URL expiry / retry / alternative stream recovery!
                    armResumeForCurrentSong(s, savedT);
                    // ── GLOBAL SPIRAL BREAKER: max 3 consecutive stream failures ──
                    const failCount = parseInt(sessionStorage.getItem('yt_fail_count') || '0') + 1;
                    sessionStorage.setItem('yt_fail_count', failCount);

                    if (failCount > 3) {
                        sessionStorage.setItem('yt_fail_count', '0'); // reset
                        console.error("Too many consecutive failures, flushing cache and skipping track.");
                        // Flush the proxy server's stale URL cache
                        if (typeof ipcRenderer !== 'undefined') ipcRenderer.invoke('flush-yt-cache').catch(() => {});
                        if (typeof showToast === 'function') showToast("🔄 Refreshing stream connections...");
                        setTimeout(() => { if (typeof advanceQueueToNext === 'function') advanceQueueToNext(); }, 1500);
                        return;
                    }

                    if (sessionStorage.getItem(recoveryKey)) {
                        console.error("Alternative stream also failed.");
                        if (typeof showToast === 'function') showToast(`❌ All alternative streams blocked.`);
                        setTimeout(() => { if (typeof advanceQueueToNext === 'function') advanceQueueToNext(); }, 2000);
                        return;
                    }
                    // Retry the SAME verified ytId once on transient stream glitches before blacklisting it
                    const retryKey = 'retried_' + s.ytId;
                    if (!sessionStorage.getItem(retryKey)) {
                        sessionStorage.setItem(retryKey, '1');
                        console.log(`Transient stream error for ${s.ytId} — retrying same ID once before fallback...`);
                        if (typeof showToast === 'function') showToast(`↻ Reconnecting: ${s.t}...`);
                        setTimeout(() => {
                            if (queue[curIdx] === s && s.ytId) playYT(port);
                        }, 800);
                        return;
                    }

                    console.log("YT Stream Crashed! Engaging emergency alternative search...");
                    if (typeof showToast === 'function') showToast(`⚠ Stream blocked. Finding alternative...`);

                    // Mark this specific video ID as broken so we don't try it again
                    sessionStorage.setItem(recoveryKey, 'true');

                    // Nuke the broken ID and trigger the auto-recover block below
                    s.ytId = null;
                    s.isYTPlaylist = true;
                    s.needsAudioStream = true;
                    s.p = '';
                    play(curIdx);
                };

                safePlay(s.p);
                // Auto-detect already-poisoned Short/clip IDs (<45s) and recover the full audio-only song
                if (!/skit|intro|outro|interlude/i.test(s.t || '') && !sessionStorage.getItem('short_checked_' + s.ytId)) {
                    const badShortId = s.ytId;
                    const checkShortDur = () => {
                        if (queue[curIdx] !== s || s.ytId !== badShortId) return;
                        if (audio.duration > 0 && audio.duration < 45 && navigator.onLine && Date.now() >= ytBotCooldownActiveUntil) {
                            console.warn(`[Short Guard] ${s.t} (${badShortId}) is only ${Math.round(audio.duration)}s — searching full track!`);
                            sessionStorage.setItem('short_checked_' + badShortId, '1');
                            sessionStorage.setItem(badShortId + '_failed', 'true');
                            s.ytId = null;
                            s.isYTPlaylist = true;
                            s.needsAudioStream = true;
                            s.p = '';
                            play(curIdx);
                        }
                    };
                    localAudio.addEventListener('loadedmetadata', checkShortDur, { once: true });
                }
            };

            // Connect to our dynamic streaming server
            if (!ytStreamPort) {
                ipcRenderer.invoke('get-yt-stream-port').then(p => {
                    ytStreamPort = p;
                    playYT(p);
                });
            } else {
                playYT(ytStreamPort);
            }

            updateOSSessionMetadata(s);
            if (typeof getLyrics === 'function') getLyrics(s);
            if (typeof startListeningSession === 'function') startListeningSession(s);
            return;
        }

        // 🔥 AUTO-RECOVERY: Prefer verified YouTube Music audio-only (SONG) tracks first, then fallback to raw YouTube video search
        if (s.isYTPlaylist && !s.ytId && s.needsAudioStream && !s.p) {
            if (typeof showToast === 'function') showToast(`🔍 Finding audio track for: ${cleanTopicText(s.t)}...`);

            (async () => {
                try {
                    const cleanArtist = cleanTopicText(s.a || '');
                    const cleanT = cleanTopicText(s.t || '');

                    // 1. Try verified YouTube Music audio-only tracks (SONG) FIRST
                    try {
                        const ytmResults = await ipcRenderer.invoke('search-yt-music', `${cleanT} ${cleanArtist}`.trim());
                        if (Array.isArray(ytmResults) && ytmResults.length > 0) {
                            const bestAudio = pickBestYTMusicMatch(ytmResults, s.t, cleanArtist);
                            if (bestAudio) {
                                const audioId = bestAudio.videoId || bestAudio.id;
                                s.ytId = audioId;
                                s.isYTPlaylist = false;
                                s.needsAudioStream = false;
                                s.apiT = bestAudio.name || bestAudio.title || s.t;
                                s.apiA = cleanTopicText(bestAudio.artist?.name || (Array.isArray(bestAudio.artists) ? bestAudio.artists.map(a => a.name).join(', ') : s.a));
                                if (typeof saveState === 'function') saveState();
                                play(curIdx);
                                return;
                            }
                        }
                    } catch (ytmErr) {
                        console.warn('YT Music audio-only recovery failed, trying raw YT:', ytmErr.message);
                    }

                    // 2. Fallback to raw YouTube video search (filter out Shorts / <50s clips)
                    const query = encodeURIComponent(`${cleanT} ${cleanArtist}`.trim());
                    const apiKey = typeof window !== 'undefined' && window.YOUTUBE_API_KEY ? window.YOUTUBE_API_KEY : YOUTUBE_API_KEY;

                    const res = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=6&q=${query}&key=${apiKey}`);
                    const data = await res.json();

                    if (data.items && data.items.length > 0) {
                        const filteredItems = data.items.filter(item => {
                            const vid = item.id?.videoId;
                            if (!vid || sessionStorage.getItem(vid + '_failed')) return false;
                            const vt = item.snippet?.title || '';
                            if (/#shorts?\b|\bchallenge\b|\breaction\b|\bsnippet\b|\bteaser\b/i.test(vt)) return false;
                            return true;
                        });

                        // Fetch exact durations so we never pick an 11s–45s Short
                        let durMap = {};
                        if (filteredItems.length > 0) {
                            try {
                                const ids = filteredItems.map(it => it.id.videoId).join(',');
                                const dRes = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids}&key=${apiKey}`);
                                const dJson = await dRes.json();
                                (dJson.items || []).forEach(v => {
                                    const m = (v.contentDetails?.duration || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
                                    if (m) {
                                        durMap[v.id] = (parseInt(m[1] || '0', 10) * 3600) + (parseInt(m[2] || '0', 10) * 60) + parseInt(m[3] || '0', 10);
                                    }
                                });
                            } catch (durErr) {}
                        }

                        let newId = null;
                        let accurateItem = null;

                        for (let item of filteredItems) {
                            const vid = item.id.videoId;
                            const dur = durMap[vid];
                            if (dur !== undefined && dur < 50) continue; // Reject Shorts / tiny clips
                            newId = vid;
                            accurateItem = item;
                            break;
                        }

                        if (newId) {
                            s.ytId = newId;
                            s.isYTPlaylist = false; // Turn off flag to prevent infinite loops

                            // 🔥 NEW: Save exact YouTube metadata for the lyrics engine
                            s.apiT = decodeHtmlText(accurateItem.snippet.title);
                            s.apiA = decodeHtmlText(accurateItem.snippet.channelTitle);

                            if (typeof saveState === 'function') saveState();
                            play(curIdx); // Play the newly found alternative video
                        } else {
                            s.isYTPlaylist = false;
                            play(curIdx); // Fallback to JioSaavn if all 3 alternatives failed
                        }
                    } else {
                        s.isYTPlaylist = false;
                        play(curIdx);
                    }
                } catch (e) {
                    console.error("YT Recovery Failed:", e);
                    s.isYTPlaylist = false;
                    play(curIdx);
                }
            })();
            return;
        }

        // YT song with no audio URL — try YouTube Music search first, then JioSaavn
        if (s.needsAudioStream && !s.p) {
            showToast(`Finding stream for: ${s.t}...`);
            (async () => {
                try {
                    const cleanArtist = cleanTopicText((s.a || '').split(',')[0].trim());
                    const cleanTitle = cleanTopicText(s.t || '')
                        .replace(/\((?:official|audio|video|lyric|lyrics|hd|hq|4k|mv|visualizer)[^)]*\)|\[(?:official|audio|video|lyric|lyrics|hd|hq|4k|mv|visualizer)[^\]]*\]/gi, '')
                        .replace(/\b(official|video|audio|lyric|lyrics|hd|hq|4k)\b/gi, '')
                        .replace(/\s+/g, ' ').trim();

                    // ── STRATEGY 1: YouTube Music Search (via backend) ──
                    // Uses the working yt-dlp stream server which bypasses all JioSaavn issues
                    let foundViaYT = false;
                    try {
                        const ytResults = await ipcRenderer.invoke('search-yt-music', `${cleanTitle} ${cleanArtist}`);
                        if (ytResults && ytResults.length > 0) {
                            const best = pickBestYTMusicMatch(ytResults, cleanTitle, cleanArtist);
                            const newId = best ? (best.videoId || (best.id && typeof best.id === 'string' ? best.id : null)) : null;
                            if (newId) {
                                console.log(`[YT Music Fallback] Found: "${best.name || best.title}" (${newId})`);
                                s.ytId = newId;
                                s.needsAudioStream = false;
                                s.isYTPlaylist = false;
                                if (typeof saveState === 'function') saveState();
                                play(curIdx);
                                foundViaYT = true;
                            }
                        }
                    } catch (ytErr) {
                        console.warn('[YT Music Fallback] Failed:', ytErr.message);
                    }

                    if (foundViaYT) return;

                    // ── STRATEGY 2: JioSaavn Search (legacy fallback) ──
                    const queries = [
                        `${cleanTitle} ${cleanArtist} official`,
                        `${cleanTitle} ${cleanArtist}`,
                        `${cleanTitle} official`,
                        `${cleanTitle}`
                    ];

                    let best = null;

                    for (const q of queries) {
                        if (best) break;
                        try {
                            let res = await fetchWithFallback(`/search/songs?query=${encodeURIComponent(q)}&limit=10`);
                            let json = await res.json();
                            let results = json.data?.results || [];

                            const titleHasVariant = containsVariantTerm(s.t);
                            if (!titleHasVariant) {
                                results = results.filter(r => {
                                    const rTitle = decodeHtmlText(r?.name || '');
                                    return !containsVariantTerm(rTitle);
                                });
                            }

                            const scored = results
                                .filter(r => Array.isArray(r?.downloadUrl) && r.downloadUrl.length > 0)
                                .map(r => {
                                    const rTitle = decodeHtmlText(r?.name || '');
                                    const rArtist = getSongArtist(r);
                                    const titleScore = tokenSimilarity(cleanTitle, rTitle) * 100;
                                    const artistScore = cleanArtist ? tokenSimilarity(cleanArtist, rArtist) * 60 : 0;
                                    const artistBonus = cleanArtist && rArtist.toLowerCase().includes(cleanArtist.toLowerCase()) ? 20 : 0;
                                    const variantPenalty = (!titleHasVariant && containsVariantTerm(rTitle)) ? 200 : 0;

                                    // 🔥 INDESTRUCTIBLE TIME FILTER: If duration is missing, penalize it heavily. If under 50s, nuke it.
                                    let durSecs = parseInt(r.duration || '0');
                                    let timePenalty = 0;
                                    if (durSecs > 0 && durSecs < 50) timePenalty = 9999; // Absolute garbage
                                    if (durSecs === 0) timePenalty = 50; // Probably garbage

                                    return {
                                        r,
                                        score: titleScore + artistScore + artistBonus - variantPenalty - timePenalty,
                                        debugInfo: `Title: "${rTitle}" | Dur: ${durSecs}s | BaseScore: ${Math.round(titleScore + artistScore)}`
                                    };
                                })
                                .filter(item => item.score > 0) // Throw out the 9999 penalized ringtones
                                .sort((a, b) => {
                                    const scoreDiff = b.score - a.score;
                                    if (Math.abs(scoreDiff) > 15) return scoreDiff;
                                    if (audio && audio.duration > 0) {
                                        const dA = Math.abs((a.r.duration || 0) - audio.duration);
                                        const dB = Math.abs((b.r.duration || 0) - audio.duration);
                                        return dA - dB;
                                    }
                                    return scoreDiff;
                                });

                            // 🔥 THE DEBUG LOGGER: Print the results to the console!
                            console.log(`🔍 [JioSaavn Fallback Debug] Searched for: "${q}"`);
                            console.log(`Found ${scored.length} viable tracks after filtering ringtones.`);
                            scored.forEach((item, idx) => {
                                console.log(`  [#${idx + 1}] Score: ${Math.round(item.score)} | ${item.debugInfo}`);
                            });

                            if (scored.length > 0 && scored[0].score > 45) {
                                best = scored[0].r;
                                console.log(`✅ Selected Best Match: "${decodeHtmlText(best.name)}"`);
                            } else {
                                console.warn(`❌ No tracks passed the 45-point threshold.`);
                            }
                        } catch (e) { /* try next query */ }
                    }

                    const url = getWorkingUrl(best?.downloadUrl);
                    if (url) {
                        s.p = url;
                        s.needsAudioStream = false;
                        s.isJioSaavnFallback = true; // 🔥 Mark as a bad fallback

                        // 🔥 NEW: Save exact API metadata for the lyrics engine
                        s.apiT = decodeHtmlText(best?.name || best?.title || '');
                        s.apiA = getSongArtist(best);

                        if (!s.cover && best?.image?.length > 0) {
                            s.cover = best.image[best.image.length - 1].url;
                            const coverEl = document.getElementById('album-cover');
                            if (coverEl) { coverEl.src = s.cover; coverEl.style.display = 'block'; }
                            document.getElementById('bg-blur').style.backgroundImage = `url(${s.cover})`;
                        }
                        // We REMOVED saveState() here so it doesn't remember this URL!
                        safePlay(s.p);
                        updateOSSessionMetadata(s);
                        if (typeof getLyrics === 'function') getLyrics(s);
                        if (typeof startListeningSession === 'function') startListeningSession(s);
                    } else {
                        showToast(`❌ No stream found for: ${s.t} — skipping`);
                        setTimeout(() => { if (typeof playNext === 'function') playNext(); }, 2000);
                    }
                } catch (e) {
                    // 🔥 GATEKEEPER: Stop skipping if the user tries to change songs while offline!
                    if (!navigator.onLine) {
                        isWaitingForNetwork = true;
                        offlineSavedTime = 0; // New song, so start at 0:00 when reconnected
                        wasPlayingBeforeOffline = true;
                        if (typeof showToast === 'function') showToast("📡 Offline. Waiting for connection...");
                        return; // DO NOT SKIP!
                    }

                    showToast(`❌ Stream error: ${s.t}`);
                    setTimeout(() => { if (typeof playNext === 'function') playNext(); }, 2000);
                }
            })();
            return;
        } else {
            tryPlayWithRetry(s, 0);
        }
    } else {
        safePlay(encodeURI(`file://${s.p.replace(/\\/g, '/')}`).replace(/#/g, '%23').replace(/\?/g, '%3F'));
        if (typeof extractAlbumArt === 'function') extractAlbumArt(s);
    }

    updateOSSessionMetadata(s);
    if (typeof getLyrics === 'function') getLyrics(s);
    if (typeof startListeningSession === 'function') startListeningSession(s);
}

function togglePlay() {
    const localAudio = document.getElementById('player');
    if (!localAudio) return;

    const s = typeof queue !== 'undefined' ? queue[curIdx] : null;
    if (!s) return;

    if (!window.hasPlayedOnce) { window.hasPlayedOnce = true; if (typeof switchToPlayerView === 'function') switchToPlayerView(); }

    const savedT = localAudio.currentTime > 0.5 ? localAudio.currentTime : getSavedResumeTime(s);
    const hasSrc = Boolean(localAudio.src && !localAudio.src.endsWith('null'));

    // If offline and we still have a loaded audio buffer, ALWAYS try playing from cache first!
    if (!navigator.onLine && hasSrc) {
        if (localAudio.paused) {
            localAudio.play().catch(() => {
                isWaitingForNetwork = true;
                offlineSavedTime = savedT;
                armResumeForCurrentSong(s, savedT);
                wasPlayingBeforeOffline = true;
                if (typeof showToast === 'function') showToast("📡 Offline. Waiting for connection...");
            });
        } else {
            if (localAudio.currentTime > 0.5) saveResumePosition(s, localAudio.currentTime, true);
            localAudio.pause();
        }
        return;
    }

    // Detect if we just booted up and the saved YouTube URL has yesterday's dead port
    const isStaleYT = s.isOnline && s.ytId && s.p && typeof ytStreamPort !== 'undefined' && ytStreamPort && !s.p.includes(`:${ytStreamPort}/`);

    // If audio source is missing, or needs an API fetch, or port is dead -> Fetch it seamlessly & resume at savedT!
    if (!hasSrc || s.needsAudioStream || isStaleYT) {
        if (savedT > 0.5) armResumeForCurrentSong(s, savedT);
        if (typeof play === 'function') play(curIdx);
        return;
    }

    if (localAudio.paused) {
        const playPromise = localAudio.play();
        if (playPromise !== undefined) {
            playPromise.catch(() => {
                // Likely expired stream URL (e.g. paused for 4+ hrs): reload & resume at exact timestamp!
                if (savedT > 0.5) armResumeForCurrentSong(s, savedT);
                if (navigator.onLine && typeof play === 'function') play(curIdx);
            });
        }
    } else {
        if (localAudio.currentTime > 0.5) saveResumePosition(s, localAudio.currentTime, true);
        localAudio.pause();
    }
}

function advanceQueueToNext() {
    pendingResumeTime = 0;
    pendingResumeSongKey = null;
    if (curIdx + 1 < queue.length) {
        saveResumePosition(queue[curIdx + 1], 0, true);
        play(curIdx + 1);
    } else {
        audio.pause(); audio.currentTime = 0;
        document.getElementById('p-icon').innerText = 'play_arrow';
    }
}

function playNext() {
    finalizeListeningSession(audio.currentTime > 0 && audio.currentTime < 30 ? 'skipped' : 'switch');
    advanceQueueToNext();
}

function playPrev() {
    finalizeListeningSession('switch');
    if (audio.currentTime > 3) { audio.currentTime = 0; return; }
    if (curIdx > 0) play(curIdx - 1);
    else audio.currentTime = 0;
}

// ==========================================
// --- AUDIO EVENT LISTENERS ---
// ==========================================
audio.addEventListener('play', () => document.getElementById('p-icon').innerText = 'pause');
audio.addEventListener('pause', () => {
    document.getElementById('p-icon').innerText = 'play_arrow';
    const curS = typeof queue !== 'undefined' ? queue[curIdx] : null;
    if (curS && audio.currentTime > 0.5) saveResumePosition(curS, audio.currentTime, true);
});
audio.onended = () => {
    finalizeListeningSession('completed');
    pendingResumeTime = 0;
    pendingResumeSongKey = null;
    const curS = typeof queue !== 'undefined' ? queue[curIdx] : null;
    if (curS) saveResumePosition(curS, 0, true);
    if (typeof handleSleepTimerOnSongEnd === 'function' && handleSleepTimerOnSongEnd()) return;
    advanceQueueToNext();
};

audio.ontimeupdate = () => {
    if (!audio.duration) return;
    const curS = typeof queue !== 'undefined' ? queue[curIdx] : null;
    if (curS && audio.currentTime > 0.5) saveResumePosition(curS, audio.currentTime);
    document.getElementById('fill').style.width = (audio.currentTime / audio.duration) * 100 + '%';
    const fmt = s => `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, '0')}`;
    document.getElementById('c-time').innerText = fmt(audio.currentTime);
    document.getElementById('t-time').innerText = fmt(audio.duration);
    if (audio.duration - audio.currentTime <= 15) preloadNextSong();
    if (lyricsEnabled && lyrics.length > 0) {
        let act = -1;
        const adjustedTime = audio.currentTime + songSyncOffset;
        for (let i = 0; i < lyrics.length; i++) { if (adjustedTime >= lyrics[i].time) act = i; else break; }
        if (act !== -1 && act !== lyrIdx) {
            lyrIdx = act;
            const ps = document.getElementsByClassName('lyric-line');
            for (let p of ps) p.classList.remove('highlight');
            if (ps[act]) {
                ps[act].classList.add('highlight');
                if (!isEditing && !isUserScrolling) {
                    lView.scrollTo({ top: ps[act].offsetTop - (lView.clientHeight / 3.5), behavior: 'smooth' });
                }
            }
        }
    }
};

// ==========================================
// --- WI-FI NETWORK CALLBACK HANDLERS ---
// ==========================================
window.addEventListener('offline', () => {
    const s = typeof queue !== 'undefined' ? queue[curIdx] : null;
    if (s && s.isOnline) {
        // 🔥 We NO LONGER pause here! Just show a toast and let the buffer keep playing.
        if (typeof showToast === 'function') showToast("📡 Wi-Fi dropped. Playing from cache...");
    }
});

// 🔥 NEW: Wait until the buffer ACTUALLY runs out before pausing!
audio.addEventListener('waiting', () => {
    if (!navigator.onLine) {
        const s = typeof queue !== 'undefined' ? queue[curIdx] : null;
        if (s && s.isOnline && !isWaitingForNetwork) {
            if (isSongSleepCached(s)) return; // Full file is saved on local disk — never pause while opening it!
            if (hasBufferedAhead(audio, 1.5)) return; // Still has cached audio — keep playing!
            const savedT = audio.currentTime > 0.5 ? audio.currentTime : getSavedResumeTime(s);
            console.warn("Buffer ran dry while offline. Pausing.");
            isWaitingForNetwork = true;
            offlineSavedTime = savedT;
            armResumeForCurrentSong(s, savedT);
            wasPlayingBeforeOffline = true;
            audio.pause();
            if (typeof showToast === 'function') showToast("📡 Buffer empty. Waiting for connection...");
        }
    }
});

window.addEventListener('online', () => {
    if (isWaitingForNetwork && queue[curIdx]) {
        isWaitingForNetwork = false;
        if (typeof showToast === 'function') showToast("🌍 Internet restored! Reconnecting stream...");
        const curS = queue[curIdx];
        const savedT = offlineSavedTime > 0.5 ? offlineSavedTime : getSavedResumeTime(curS);
        if (savedT > 0.5) armResumeForCurrentSong(curS, savedT);
        play(curIdx);
    }
});

const pb = document.getElementById('pb');
const hoverTime = document.getElementById('hover-time');

pb.addEventListener('mousemove', (e) => {
    if (!audio.duration || !isFinite(audio.duration)) return;
    const rect = pb.getBoundingClientRect();
    const offsetX = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
    const pct = offsetX / rect.width;
    const time = pct * audio.duration;
    const fmt = s => `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, '0')}`;

    hoverTime.style.left = `${(pct * 100)}%`;
    hoverTime.textContent = fmt(time);
    hoverTime.style.opacity = '1';
});

pb.addEventListener('mouseleave', () => {
    hoverTime.style.opacity = '0';
});

pb.addEventListener('click', (e) => {
    if (audio.duration && isFinite(audio.duration)) {
        const rect = pb.getBoundingClientRect();
        const offsetX = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
        audio.currentTime = (offsetX / rect.width) * audio.duration;
    }
});

// ==========================================
// --- MEDIA SESSION (OS INTEGRATION) ---
// ==========================================
if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', () => togglePlay());
    navigator.mediaSession.setActionHandler('pause', () => togglePlay());
    navigator.mediaSession.setActionHandler('nexttrack', () => playNext());
    navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
}

// ==========================================
// --- BACKGROUND AUDIO PRELOADER ---
// ==========================================
async function preloadNextSong() {
    if (!navigator.onLine) return;
    if (Date.now() < ytBotCooldownActiveUntil) return;
    if (typeof sleepTimerState !== 'undefined' && (sleepTimerState.mode === 'end' || (sleepTimerState.mode === 'songs' && sleepTimerState.songsLeft <= 0))) return;
    const nextIdx = curIdx + 1;
    if (nextIdx >= queue.length) return;
    if (lastPreloadedIdx === nextIdx) return;
    const nextSong = queue[nextIdx];
    if (isSongSleepCached(nextSong)) { lastPreloadedIdx = nextIdx; return; }

    if (nextSong.isOnline && nextSong.ytId) {
        lastPreloadedIdx = nextIdx;
        console.log(`[Preloader] Silently caching next YT track: ${nextSong.t}...`);

        // Grab port if we don't have it yet
        if (typeof ytStreamPort === 'undefined' || !ytStreamPort) {
            ytStreamPort = await ipcRenderer.invoke('get-yt-stream-port');
        }

        // Assign the native URL early
        nextSong.p = `http://127.0.0.1:${ytStreamPort}/${encodeURIComponent(nextSong.ytId)}`;
        nextSong.needsAudioStream = false;
        if (typeof saveState === 'function') saveState();

        // Create a Ghost Audio tag to force the browser to download the next song into cache right now
        const ghostAudio = new Audio();
        ghostAudio.preload = "auto";
        ghostAudio.src = nextSong.p;
        return;
    }

    if (!nextSong.isOnline || (!nextSong.needsAudioStream && nextSong.p)) return;
    lastPreloadedIdx = nextIdx;
    console.log(`[Preloader] Silently fetching audio for next track: ${nextSong.t}...`);
    let foundStream = false;
    const saavnEndpoints = [
        `/search/songs?query=${encodeURIComponent(nextSong.a + " " + nextSong.t)}&limit=1`,
        `/search/songs?query=${encodeURIComponent(nextSong.t)}&limit=1`
    ];
    for (const endpoint of saavnEndpoints) {
        try {
            let res = await fetchWithFallback(endpoint);
            if (!res.ok) continue;
            let json = await res.json();
            let results = json.data?.results || json.data?.songs?.results || [];
            const bestMatch = pickBestApiMatch(results, nextSong.t, nextSong.a);
            if (bestMatch && bestMatch.downloadUrl?.length > 0) {
                let dlArray = bestMatch.downloadUrl;
                let dlObj = dlArray.find(u => u.quality === '160kbps') || dlArray[dlArray.length > 1 ? dlArray.length - 2 : 0];
                if (dlObj && dlObj.url) {
                    nextSong.p = dlObj.url.replace('aac.saavncdn.com', 'c.saavncdn.com');
                    foundStream = true; break;
                }
            }
        } catch (e) { console.warn("[Preloader] Endpoint failed, trying next..."); }
    }
    if (foundStream && nextSong.p) { nextSong.needsAudioStream = false; saveState(); }
}

// ==========================================
// --- SEARCH (HYBRID LOCAL + ONLINE) ---
// ==========================================
let searchTimeout;

function filterQueue(query, targetId, isImmersive = false) {
    const target = document.getElementById(targetId);
    if (!target) return;
    if (!query || query.trim() === '') {
        target.style.display = 'none'; target.innerHTML = '';
        if (targetId === 'queue-list') draw();
        return;
    }
    target.style.display = 'block';
    const q = query.toLowerCase();

    let html = `<div style="padding:10px 10px 5px; color:var(--accent); font-size:0.75rem; font-weight:bold; letter-spacing:1px; text-transform:uppercase;">Local Queue</div>`;
    let localFound = false;
    queue.forEach((s, i) => {
        if ((s.t || '').toLowerCase().includes(q) || (s.a || '').toLowerCase().includes(q)) {
            localFound = true;
            let icon = s.isOnline ? "cloud" : "audiotrack";
            let encodedSong = encodeURIComponent(JSON.stringify(s));
            html += `
                <div class="item" data-type="local-search-result" data-song="${encodedSong}" onclick="playNextSearch(${i}, '${targetId}')" style="cursor:pointer;">
                    <div class="item-left" style="display:flex; align-items:center;"><span style="color:var(--dim); margin-right:8px; font-size:0.85rem;">${i + 1}</span><span class="material-icons-round" style="font-size:16px; margin-right:6px;">${icon}</span> <span style="margin:0; padding:0;">${s.t} - <small>${s.a}</small></span></div>
                </div>`;
        }
    });
    if (!localFound) html += `<div style="padding:10px; color:var(--dim); text-align:center; font-size: 0.85rem;">No local match</div>`;

    // 🔥 THE FIX: Auto-clean duplicate history permanently (Keeps newest play)
    let rawHistory = JSON.parse(localStorage.getItem('playHistory') || '[]');
    let history = [];
    let seenHist = new Set();

    for (let i = rawHistory.length - 1; i >= 0; i--) {
        let s = rawHistory[i];
        const key = ((s.t || '') + "::" + (s.a || '')).toLowerCase();
        if (!seenHist.has(key)) {
            seenHist.add(key);
            history.unshift(s);
        }
    }
    localStorage.setItem('playHistory', JSON.stringify(history));

    let historyMatches = history.filter(s => (s.t || '').toLowerCase().includes(q) || (s.a || '').toLowerCase().includes(q));
    if (historyMatches.length > 0) {
        html += `<div style="padding:15px 10px 5px; color:#b57bff; font-size:0.75rem; font-weight:bold; letter-spacing:1px; text-transform:uppercase; border-top:1px solid #333; margin-top:5px;">From Your History</div>`;
        historyMatches.slice(0, 4).forEach((s) => {
            let safeT = s.t ? s.t.replace(/'/g, "\\'").replace(/"/g, '&quot;') : 'Unknown';
            let safeA = s.a ? s.a.replace(/'/g, "\\'").replace(/"/g, '&quot;') : 'Unknown';
            let coverHtml = s.cover
                ? `<img src="${s.cover}" style="width:30px; height:30px; border-radius:4px; margin-right:10px; object-fit:cover;">`
                : `<span class="material-icons-round" style="font-size:16px; color:var(--dim); margin-right:10px;">history</span>`;
            let encodedSong = encodeURIComponent(JSON.stringify(s));
            html += `
                <div class="item" data-type="history-search-result" data-song="${encodedSong}" onclick="playFromHistorySearch('${encodedSong}', '${targetId}')" style="cursor:pointer; border-left: 3px solid #b57bff; align-items: center; padding: 8px 10px;">
                    ${coverHtml}
                    <div style="flex:1; display:flex; flex-direction:column; justify-content:center; overflow:hidden; pointer-events:none;">
                        <div style="color:white; font-size:0.9rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin:0; padding:0;">${safeT}</div>
                        <div style="color:var(--dim); font-size:0.75rem; margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin:0; padding:0;">${safeA}</div>
                    </div>
                </div>`;
        });
    }

    html += `<div style="padding:15px 10px 5px; color:var(--accent); font-size:0.75rem; font-weight:bold; letter-spacing:1px; text-transform:uppercase; border-top:1px solid #333; margin-top:5px;">Global Online Search</div>`;
    html += `<div id="${targetId}-online" style="padding-right: 5px;"><div style="padding:15px; color:var(--dim); text-align:center; font-size: 0.85rem; display:flex; justify-content:center; align-items:center; gap:8px;"><span class="material-icons-round" style="animation: spin 1s linear infinite;">sync</span> Searching the world...</div></div>`;

    target.innerHTML = html;
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => fetchOnlineSearch(query, `${targetId}-online`), 800);
}



async function fetchOnlineSearch(query, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;

    let html = "";
    let totalResultsCount = 0;

    // ==========================================
    // 1. FETCH & RENDER YOUTUBE MUSIC (NATIVE SCRAPER - NO LIMITS - RED)
    // ==========================================
    try {
        const enhancedQuery = query.toLowerCase().includes('song') ? query : query + ' song';

        // 🔥 Use the new Backend IPC! This fixes all the red console errors!
        const ytResults = await ipcRenderer.invoke('search-yt-music', enhancedQuery);

        if (ytResults && ytResults.length > 0) {
            ytResults.slice(0, 8).forEach(song => {
                let title = song.name || 'Unknown';
                let artist = song.artist?.name || 'Unknown Artist';

                // --- KEPT YOUR CLEAN DUPLICATE ARTIST NAMES LOGIC ---
                let lowerTitle = title.toLowerCase();
                let lowerArtist = artist.toLowerCase();

                if (lowerTitle.startsWith(lowerArtist + ' - ')) {
                    title = title.substring(artist.length + 3).trim();
                } else if (title.includes(' - ')) {
                    let parts = title.split(' - ');
                    if (parts[0].toLowerCase().includes(lowerArtist) || lowerArtist.includes(parts[0].toLowerCase())) {
                        title = parts.slice(1).join(' - ').trim();
                    }
                }
                if (title.endsWith('-')) title = title.slice(0, -1).trim();
                // ----------------------------------------------------

                let cover = song.thumbnails && song.thumbnails.length > 0 ? song.thumbnails[song.thumbnails.length - 1].url : "https://via.placeholder.com/150";
                let ytId = song.videoId;

                let safeT = title.replace(/'/g, "\\'").replace(/"/g, '&quot;');
                let safeA = artist.replace(/'/g, "\\'").replace(/"/g, '&quot;');
                let safeC = cover.replace(/'/g, "\\'").replace(/"/g, '&quot;');

                // Create the perfect song object
                let songObj = { t: title, a: artist, cover: cover, ytId: ytId, isOnline: true, p: "", needsAudioStream: true };
                let encodedSong = encodeURIComponent(JSON.stringify(songObj));

                totalResultsCount++;
                html += `
                    <div class="item" data-type="search-result" data-song="${encodedSong}" onclick="if(typeof act === 'function') act('${encodedSong}'); else playSearchItem('${encodedSong}', '${containerId}')" style="cursor:pointer; border-left: 3px solid #ff4c4c; align-items: center; padding: 8px 10px;">
                        <img src="${cover}" style="width:40px; height:40px; border-radius:6px; margin-right:12px; object-fit:cover; box-shadow: 0 4px 8px rgba(0,0,0,0.5);">
                        <div style="flex:1; display:flex; flex-direction:column; justify-content:center; overflow:hidden; pointer-events:none;">
                            <div style="color:white; font-size:0.95rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                                <span class="material-icons-round" style="font-size:14px; color:#ff4c4c; vertical-align:middle; margin-right:4px;">play_circle</span>${title}
                            </div>
                            <div style="color:var(--dim); font-size:0.8rem; margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${artist} <small style="color:#ff4c4c; font-size:0.65rem; margin-left:4px; border:1px solid #ff4c4c; padding:0px 3px; border-radius:3px;">YT</small></div>
                        </div>
                    </div>`;
            });
        }
    } catch (e) {
        console.error("Native YouTube Search Layer Failed:", e);
    }

    // ==========================================
    // 2. FETCH & RENDER JIOSAAVN (FALLBACK LAYER - LIMIT 5 - BLUE)
    // ==========================================
    try {
        let saavnRes = await fetchWithFallback(`/search/songs?query=${encodeURIComponent(query)}&limit=5`);
        if (saavnRes.ok) {
            let saavnJson = await saavnRes.json();
            let saavnResults = saavnJson.data?.results || saavnJson.data?.songs?.results || [];

            if (saavnResults.length > 0) {
                saavnResults.forEach(song => {
                    let title = decodeHtmlText(song.name || song.title || '');
                    let artist = getSongArtist(song);
                    let cover = song.image?.[2]?.url || song.image?.[song.image.length - 1]?.url || '';
                    let downloadUrl = getWorkingUrl(song.downloadUrl) || '';

                    let safeT = title.replace(/'/g, "\\'").replace(/"/g, '&quot;');
                    let safeA = artist.replace(/'/g, "\\'").replace(/"/g, '&quot;');
                    let safeC = cover.replace(/'/g, "\\'").replace(/"/g, '&quot;');
                    let safeDL = downloadUrl.replace(/'/g, "\\'").replace(/"/g, '&quot;');

                    totalResultsCount++;
                    html += `
                        <div class="item" data-type="search-result" data-title="${safeT}" data-artist="${safeA}" data-cover="${safeC}" data-url="${safeDL}" data-ytid="" onclick="addNextOnline('${safeT}', '${safeA}', '${safeC}', '${safeDL}', '')" style="cursor:pointer; border-left: 3px solid #0076ff; align-items: center; padding: 8px 10px;">
                            <img src="${cover}" style="width:40px; height:40px; border-radius:6px; margin-right:12px; object-fit:cover; box-shadow: 0 4px 8px rgba(0,0,0,0.5);">
                            <div style="flex:1; display:flex; flex-direction:column; justify-content:center; overflow:hidden; pointer-events:none;">
                                <div style="color:white; font-size:0.95rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                                    <span class="material-icons-round" style="font-size:14px; color:#0076ff; vertical-align:middle; margin-right:4px;">cloud_download</span>${title}
                                </div>
                                <div style="color:var(--dim); font-size:0.8rem; margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${artist} <small style="color:#0076ff; font-size:0.65rem; margin-left:4px; border:1px solid #0076ff; padding:0px 3px; border-radius:3px;">SAAVN</small></div>
                            </div>
                        </div>`;
                });
            }
        }
    } catch (e) {
        console.error("JioSaavn Search Layer Failed:", e);
    }

    // ==========================================
    // 3. UI RENDER GUARD
    // ==========================================
    if (totalResultsCount > 0) {
        container.innerHTML = html;
    } else {
        container.innerHTML = `<div style="padding:10px; color:var(--dim); text-align:center; font-size: 0.85rem;">No mixed online results found.</div>`;
    }
}

function addNextOnline(title, artist, cover, url) {
    const newSong = { t: title, a: artist, p: url, isOnline: true, cover: cover, needsAudioStream: false };
    const insertPos = queue.length === 0 ? 0 : curIdx + 1;
    queue.splice(insertPos, 0, newSong);
    const sideResults = document.getElementById('sidebar-search-results');
    const immResults = document.getElementById('imm-search-results');
    if (sideResults) sideResults.style.display = 'none';
    if (immResults) immResults.style.display = 'none';
    draw(); saveState();
    if (typeof switchToPlayerView === 'function') switchToPlayerView();
    if (queue.length === 1) play(0);
    else play(insertPos);
}

function addOnlineSong(encodedSong) {
    const s = JSON.parse(decodeURIComponent(encodedSong));
    const insertPos = queue.length === 0 ? 0 : curIdx + 1;
    queue.splice(insertPos, 0, s);
    const sideSearch = document.getElementById('sidebar-search-results');
    const immSearch = document.getElementById('imm-search-results');
    if (sideSearch) sideSearch.style.display = 'none';
    if (immSearch) immSearch.style.display = 'none';
    draw(); saveState(); play(insertPos);
}

function playNextSearch(index, targetId) {
    const resultsDivs = ['sidebar-search-results', 'imm-search-results'];
    resultsDivs.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
    if (index === curIdx) return;
    const [selectedSong] = queue.splice(index, 1);
    if (index < curIdx) curIdx--;
    queue.splice(curIdx + 1, 0, selectedSong);
    play(curIdx + 1);
    draw(); saveState();
}

// ==========================================
// --- SEARCH BAR HIDE/SHOW LOGIC ---
// ==========================================
const sideSearch = document.getElementById('sidebar-search');
const immSearch = document.getElementById('imm-search');
const immResults = document.getElementById('imm-search-results');
const queueList = document.getElementById('queue-list');

document.addEventListener('click', (e) => {
    if (sideSearch && queueList) {
        if (e.target !== sideSearch && !queueList.contains(e.target)) {
            if (sideSearch.value.trim().length > 0) {
                const savedText = sideSearch.value;
                sideSearch.value = '';
                draw();
                sideSearch.value = savedText;
            }
        }
    }
    if (immSearch && immResults) {
        if (e.target !== immSearch && !immResults.contains(e.target)) {
            immResults.style.display = 'none';
        }
    }

    // 🔥 NEW: Close Playlist Search when clicking outside
    const plSearchWrap = document.getElementById('pl-search-wrap');
    if (plSearchWrap && plSearchWrap.classList.contains('search-open')) {
        // Don't close if they clicked inside the search bar, or if they clicked the magnifying glass itself
        if (!plSearchWrap.contains(e.target) && e.target.innerText !== 'search') {
            if (typeof togglePlaylistSearch === 'function') togglePlaylistSearch();
        }
    }
});

if (sideSearch) {
    sideSearch.addEventListener('focus', () => {
        if (sideSearch.value.trim().length > 0) filterQueue(sideSearch.value, 'queue-list');
    });
}

if (immSearch) {
    immSearch.addEventListener('focus', () => {
        if (immSearch.value.trim().length > 0) immResults.style.display = 'block';
    });
}

// ==========================================
// --- DRAG AND DROP ---
// ==========================================
function dragStart(e, i) {
    e.dataTransfer.setData('text/plain', i);
    setTimeout(() => e.target.style.opacity = '0.01', 0);
}

function dragEnd(e) { e.target.style.opacity = '1'; draw(); }

function dragOver(e) {
    e.preventDefault();
    const container = e.currentTarget.closest('.list-container');
    if (container) {
        const cRect = container.getBoundingClientRect();
        const y = e.clientY - cRect.top;
        if (y < 60) container.scrollTop -= (60 - y) * 0.4;
        else if (y > cRect.height - 60) container.scrollTop += (y - (cRect.height - 60)) * 0.4;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.boxShadow = e.clientY > rect.top + rect.height / 2
        ? '0 2px 0 var(--accent)' : '0 -2px 0 var(--accent)';
}

function dragLeave(e) { e.currentTarget.style.boxShadow = ''; }

function drop(e, i) {
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.style.boxShadow = '';
    const hoverQueue = document.getElementById('hover-q');
    if (hoverQueue) hoverQueue.classList.remove('drag-active');

    const fromText = e.dataTransfer.getData('text/plain');
    if (!fromText && e.dataTransfer.files.length > 0) { insertFilesAt(e.dataTransfer.files, i); return; }
    const from = parseInt(fromText);
    if (from === i || isNaN(from)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    let insertAt = i;
    if (e.clientY > rect.top + rect.height / 2) insertAt++;
    if (from < insertAt) insertAt--;
    if (from === insertAt) return;
    const [moved] = queue.splice(from, 1);
    queue.splice(insertAt, 0, moved);
    if (curIdx === from) curIdx = insertAt;
    else if (from < curIdx && insertAt >= curIdx) curIdx--;
    else if (from > curIdx && insertAt <= curIdx) curIdx++;
    draw(); saveState();
}

// ==========================================
// --- FILE HANDLING ---
// ==========================================
function insertFilesAt(files, index) {
    const news = Array.from(files).filter(f => f.name.endsWith('.mp3')).map(f => {
        const fullPath = webUtils.getPathForFile(f);
        const baseName = f.name.replace('.mp3', '');
        let artist = "Unknown Artist", title = baseName;
        const dashIndex = baseName.indexOf('-');
        if (dashIndex !== -1) { artist = baseName.substring(0, dashIndex).trim(); title = baseName.substring(dashIndex + 1).trim(); }
        artist = cleanTopicText(artist) || 'Unknown Artist';
        title = cleanTopicText(title) || baseName;
        return { t: title, a: artist, p: fullPath };
    });
    if (news.length > 0) {
        const wasEmpty = queue.length === 0;
        queue.splice(index, 0, ...news);
        if (!wasEmpty && index <= curIdx) curIdx += news.length;
        draw(); saveState();
        if (wasEmpty) play(0);
        setTimeout(() => {
            const qList = document.getElementById('queue-list');
            const hList = document.getElementById('hover-queue-list');
            if (qList && qList.children[index]) qList.children[index].scrollIntoView({ behavior: 'smooth', block: 'center' });
            if (hList && hList.children[index]) hList.children[index].scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 100);
    }
}

document.getElementById('fld').onchange = (e) => { insertFilesAt(e.target.files, queue.length); e.target.value = ''; };
document.getElementById('fls').onchange = (e) => { insertFilesAt(e.target.files, queue.length); e.target.value = ''; };
document.getElementById('fls-next').onchange = (e) => {
    const insertPos = queue.length === 0 ? 0 : curIdx + 1;
    insertFilesAt(e.target.files, insertPos);
    e.target.value = '';
};

const sidebarEl = document.querySelector('.yt-sidebar');
if (sidebarEl) {
    sidebarEl.addEventListener('dragover', e => e.preventDefault());
    sidebarEl.addEventListener('drop', e => {
        e.preventDefault(); e.stopPropagation();
        if (draggedIdx === null && e.dataTransfer.files.length > 0) insertFilesAt(e.dataTransfer.files, queue.length);
    });
}

const hoverHitbox = document.querySelector('.hover-queue-hitbox');
const hoverQueue = document.getElementById('hover-q');
if (hoverHitbox && hoverQueue) {
    hoverHitbox.addEventListener('dragenter', (e) => {
        if (document.body.classList.contains('immersive')) hoverQueue.classList.add('drag-active');
    });
    hoverQueue.addEventListener('dragover', (e) => e.preventDefault());
    hoverQueue.addEventListener('dragleave', (e) => {
        if (!hoverQueue.contains(e.relatedTarget)) hoverQueue.classList.remove('drag-active');
    });
    hoverQueue.addEventListener('drop', (e) => {
        hoverQueue.classList.remove('drag-active');
        e.preventDefault(); e.stopPropagation();
        if (typeof draggedIdx === 'undefined' || draggedIdx === null) {
            if (e.dataTransfer.files.length > 0) insertFilesAt(e.dataTransfer.files, queue.length);
        }
    });
}

// Safety fallback: if they drop anywhere, or drag out of the window entirely, close the queue
document.addEventListener('drop', () => {
    if (hoverQueue) hoverQueue.classList.remove('drag-active');
});
document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget && hoverQueue) hoverQueue.classList.remove('drag-active');
});

// ==========================================
// --- KEYBOARD SHORTCUTS ---
// ==========================================
document.addEventListener('keydown', (e) => {
    if ((e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') && e.key.toLowerCase() !== 'escape') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    switch (e.key.toLowerCase()) {
        case 'escape':
            e.preventDefault();
            if (document.activeElement) document.activeElement.blur();

            const sidebarInput = document.getElementById('sidebar-search');
            const sidebarResults = document.getElementById('sidebar-search-results');
            if (sidebarInput) sidebarInput.value = '';
            if (sidebarResults) { sidebarResults.style.display = 'none'; sidebarResults.innerHTML = ''; }

            const immInput2 = document.getElementById('imm-search');
            const immDrop = document.getElementById('imm-search-results');
            if (immInput2) immInput2.value = '';
            if (immDrop) { immDrop.style.display = 'none'; immDrop.innerHTML = ''; }

            // 🔥 NEW: Close Playlist Search on Escape
            const plSearchWrap = document.getElementById('pl-search-wrap');
            if (plSearchWrap && plSearchWrap.classList.contains('search-open')) {
                if (typeof togglePlaylistSearch === 'function') togglePlaylistSearch();
            }

            draw();
            break;
        case ' ':
            e.preventDefault(); togglePlay(); break;
        case 'arrowleft':
            e.preventDefault();
            break;
        case 'arrowright':
            e.preventDefault();
            break;
        case 'arrowup':
            e.preventDefault();
            audio.volume = Math.min(1, audio.volume + 0.05);
            showToast(`Volume: ${Math.round(audio.volume * 100)}%`);
            if (volSlider) volSlider.value = audio.volume;
            localStorage.setItem('playerVol', audio.volume); // 🔥 Added save!
            break;
        case 'arrowdown':
            e.preventDefault();
            audio.volume = Math.max(0, audio.volume - 0.05);
            showToast(`Volume: ${Math.round(audio.volume * 100)}%`);
            if (volSlider) volSlider.value = audio.volume;
            localStorage.setItem('playerVol', audio.volume); // 🔥 Added save!
            break;
        case 'm':
            e.preventDefault();
            const playerView = document.getElementById('view-player');
            if (playerView && playerView.classList.contains('active')) switchToHomeView();
            else if (queue.length > 0) switchToPlayerView();
            break;
        case 'r':
            e.preventDefault();
            if (document.body.classList.contains('retry-mode')) {
                if (typeof exitRetryUI === 'function') exitRetryUI();
            } else {
                if (typeof triggerRetryUI === 'function') triggerRetryUI();
            }
            break;
        case 's':
            e.preventDefault();
            const isImmersive = document.body.classList.contains('immersive');
            const targetSearch = document.getElementById(isImmersive ? 'imm-search' : 'sidebar-search');
            if (targetSearch) targetSearch.focus();
            break;
        case 'x':
            e.preventDefault();
            const blockBtn = document.getElementById('btn-nolyrics');
            if (blockBtn) blockBtn.click();
            break;
        case 't': e.preventDefault(); toggleLyrics(); break;
        case 'z':
            e.preventDefault();
            shuffleRemaining();
            showToast("Queue Shuffled! 🔀");
            break;
    }
});

window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
    if (e.key === 'MediaTrackNext') playNext();
    if (e.key === 'MediaTrackPrevious') playPrev();
    if (e.key === 'MediaPlayPause') togglePlay();
    if (e.key === 'ArrowRight') {
        if (audio.duration) {
            const step = e.repeat ? 1.2 : 5;
            audio.currentTime = Math.min(audio.duration, audio.currentTime + step);
        }
    }
    if (e.key === 'ArrowLeft') {
        if (audio.duration) {
            const step = e.repeat ? 1.2 : 5;
            audio.currentTime = Math.max(0, audio.currentTime - step);
        }
    }
});

// ==========================================
// --- MISC WINDOW HANDLERS ---
// ==========================================
window.act = function (songDataStr) {
    try {
        let song = JSON.parse(decodeURIComponent(songDataStr));
        if (!song.p && !song.url) song.needsAudioStream = true;
        let insertPos = queue.length === 0 ? 0 : (typeof curIdx !== 'undefined' ? curIdx + 1 : queue.length);
        queue.splice(insertPos, 0, song);
        if (typeof draw === 'function') draw();
        if (typeof play === 'function') play(insertPos);
        if (typeof showToast === 'function') showToast(`Playing: ${song.t}`);
        document.body.classList.add('player-mode');
        document.body.classList.remove('home-mode');
        if (typeof switchView === 'function') switchView('player');
        if (typeof closeSearchDropdowns === 'function') closeSearchDropdowns();
    } catch (e) { console.error("Failed to parse clicked song data:", e); }
};

// Override openHistoryView to prevent double-definition conflict
window.openHistoryView = function () {
    const histView = document.getElementById('view-history');
    if (histView && histView.classList.contains('active')) {
        if (typeof switchToHomeView === 'function') switchToHomeView();
        return;
    }
    document.body.classList.add('home-mode');
    document.body.classList.remove('player-mode', 'immersive');
    if (typeof switchView === 'function') switchView('history');
    if (typeof renderHistoryView === 'function') renderHistoryView();
    const histBtnIcon = document.querySelector('.top-nav-bar button .material-icons-round');
    if (histBtnIcon && histBtnIcon.innerText === 'history') {
        histBtnIcon.style.animation = 'none';
        void histBtnIcon.offsetWidth;
        histBtnIcon.style.animation = 'spin-once 0.5s cubic-bezier(0.4, 0, 0.2, 1)';
    }
};

// Safe scroll override
window.scrollToCurrentSong = function () {
    try {
        if (queue.length === 0) return;
        setTimeout(() => {
            const qList = document.getElementById('queue-list');
            const hList = document.getElementById('hover-queue-list');
            if (qList && qList.children[curIdx]) {
                qList.children[curIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            if (hList && hList.children[curIdx]) {
                const item = hList.children[curIdx];
                hList.scrollTo({
                    top: item.offsetTop - (hList.clientHeight / 2) + (item.clientHeight / 2),
                    behavior: 'smooth'
                });
            }
        }, 150);
    } catch (e) { console.warn("Scroll bypassed safely."); }
};

// ==========================================
// --- SMART ONLINE BUFFER PERCENTAGE ---
// ==========================================
window.addEventListener('load', () => {
    const audioEl = document.getElementById('player');
    const pctEl = document.getElementById('buffer-pct');
    if (!audioEl || !pctEl) return;

    let currentBufferDisplay = 0;
    let targetBufferActual = 0;
    let bufferAnimFrame = null;
    let isFullyLoaded = false;

    // Triggered the exact millisecond you click play
    audioEl.addEventListener('loadstart', () => {
        const s = typeof queue !== 'undefined' ? queue[curIdx] : null;
        if (s && s.isOnline) {
            pctEl.style.display = 'inline-block';
            pctEl.innerText = '0%';
            currentBufferDisplay = 0;

            // 🔥 THE FAKE OUT: Instantly target 30% so the UI feels ultra-responsive
            targetBufferActual = 30;
            isFullyLoaded = false;

            cancelAnimationFrame(bufferAnimFrame);
            animateBufferText();
        } else {
            pctEl.style.display = 'none'; // Hide instantly for local MP3s
        }
    });

    // Triggers periodically as the browser grabs chunks of the song
    audioEl.addEventListener('progress', () => {
        if (isFullyLoaded) return;

        // Every time we get a chunk of data, bump the target up a bit (maxing around 85%)
        if (targetBufferActual < 85) {
            targetBufferActual += 15;
        }
    });

    // 🔥 THE FINISH LINE: The exact millisecond the song actually outputs sound!
    audioEl.addEventListener('playing', () => {
        sessionStorage.setItem('yt_fail_count', '0');
        if (isFullyLoaded) return;
        isFullyLoaded = true;
        targetBufferActual = 100; // Force it to finish the animation
    });

    // The magical smooth counting animation
    function animateBufferText() {
        if (pctEl.style.display === 'none') return;

        // Smoothly interpolate the display number towards the target
        if (currentBufferDisplay < targetBufferActual) {
            // If the song is playing, count up ultra-fast. If just buffering, count normally.
            let speed = isFullyLoaded ? 0.4 : 0.05;
            currentBufferDisplay += (targetBufferActual - currentBufferDisplay) * speed;

            if (targetBufferActual - currentBufferDisplay < 0.5) {
                currentBufferDisplay = targetBufferActual;
            }
        }

        let displayVal = Math.floor(currentBufferDisplay);
        if (displayVal > 100) displayVal = 100;

        pctEl.innerText = displayVal + '%';

        // Once it hits 100%, wait half a second and hide it
        if (displayVal >= 100) {
            setTimeout(() => {
                if (pctEl.innerText === '100%') pctEl.style.display = 'none';
            }, 500);
            return;
        }

        // Loop the animation
        bufferAnimFrame = requestAnimationFrame(animateBufferText);
    }
});
//yo
