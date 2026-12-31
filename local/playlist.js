// ==========================================
// --- PLAYLIST.JS ---
// Handles: YouTube playlists, JioSaavn playlists, homepage carousels,
//          listening history, dual queue system, sidebar playlists,
//          local favorites, AI taste profiler
// Loaded BEFORE renderer.js in index.html
// ==========================================

// ==========================================
// --- DUAL QUEUE STATE ---
// ==========================================
// NOTE: queue, curIdx, mainQueue, mainIdx, plQueue, plIdx, activeQMode
//       are declared in renderer.js as shared globals.

let currentLoadedPlaylist = [];
let activePlaylistLoadId = 0;

// ==========================================
// --- DUAL QUEUE SWITCHER ---
// ==========================================
function switchQueueMode(mode) {
    // Always sync arrays before switching — no early return
    if (activeQMode === 'main') { mainQueue = [...queue]; mainIdx = curIdx; }
    else { plQueue = [...queue]; plIdx = curIdx; }

    activeQMode = mode;

    if (activeQMode === 'main') { queue = [...mainQueue]; curIdx = mainIdx; }
    else { queue = [...plQueue]; curIdx = plIdx; }

    const btnMain = document.getElementById('btn-q-main');
    const btnPl = document.getElementById('btn-q-pl');
    if (btnMain) btnMain.classList.toggle('active', mode === 'main');
    if (btnPl) btnPl.classList.toggle('active', mode === 'playlist');

    draw(); saveState(); showToast(`Switched to ${mode === 'main' ? 'Main Queue' : 'Playlist Queue'}`);
}

// ==========================================
// --- YOUTUBE PLAYLIST IMPORT MODAL ---
// ==========================================
window.importYTPlaylist = function () {
    let modal = document.createElement('div');
    modal.style.cssText = "position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.8);z-index:30000;display:flex;justify-content:center;align-items:center;backdrop-filter:blur(10px);";
    modal.innerHTML = `
        <div style="background:#1b1b1b;padding:30px;border-radius:12px;width:450px;border:1px solid #333;box-shadow:0 20px 50px rgba(0,0,0,0.8);">
            <h2 style="margin-top:0;color:white;font-size:1.2rem;">Import YouTube Playlist</h2>
            <p style="color:var(--dim);font-size:0.85rem;">Paste a YouTube playlist URL or just the playlist ID (e.g. PLxxxxx)</p>
            <input type="text" id="yt-pl-input" placeholder="https://youtube.com/playlist?list=PLxxxxx" style="width:100%;box-sizing:border-box;padding:10px;margin:10px 0;background:rgba(0,0,0,0.5);border:1px solid #444;color:white;border-radius:6px;outline:none;font-size:0.95rem;">
            <input type="text" id="yt-pl-name" placeholder="Playlist name (optional)" style="width:100%;box-sizing:border-box;padding:10px;margin:5px 0 15px;background:rgba(0,0,0,0.5);border:1px solid #444;color:white;border-radius:6px;outline:none;font-size:0.9rem;">
            <div style="display:flex;justify-content:flex-end;gap:10px;">
                <button id="yt-pl-cancel" style="padding:8px 15px;background:transparent;border:none;color:#aaa;cursor:pointer;font-size:0.95rem;">Cancel</button>
                <button id="yt-pl-ok" style="padding:8px 20px;background:var(--accent,#4cc2ff);border:none;color:black;font-weight:bold;border-radius:6px;cursor:pointer;font-size:0.95rem;">Import</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    const input = document.getElementById('yt-pl-input');
    input.focus();
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('yt-pl-ok').click(); });
    document.getElementById('yt-pl-cancel').onclick = () => modal.remove();
    document.getElementById('yt-pl-ok').onclick = () => {
        let raw = input.value.trim();
        let name = document.getElementById('yt-pl-name').value.trim() || 'YouTube Playlist';
        modal.remove();
        if (!raw) return;
        let playlistId = raw;
        const listMatch = raw.match(/[?&]list=([A-Za-z0-9_-]+)/);
        if (listMatch) playlistId = listMatch[1];
        let saved = JSON.parse(localStorage.getItem('customYTPlaylists') || '[]');
        if (!saved.some(p => p.id === playlistId)) {
            saved.push({ id: playlistId, title: name });
            localStorage.setItem('customYTPlaylists', JSON.stringify(saved));
            renderSidebarPlaylists();
        }
        fetchYTPlaylist(playlistId, name);
    };
};

// ==========================================
// --- FETCH + OPEN YOUTUBE PLAYLIST ---
// ==========================================
async function fetchYTPlaylist(playlistId, titleName = "YouTube Playlist") {
    showToast("Syncing with YouTube Music...");
    await openPlaylist(playlistId, titleName);
}

async function preloadSidebarPlaylistNames() {
    const links = Array.from(document.querySelectorAll('.playlist-link[data-playlist-id]'));
    for (const link of links) {
        const playlistId = link.getAttribute('data-playlist-id');
        if (!playlistId) continue;

        // ── ADD HERE: Check cache before making any network call ──
        try {
            const _c = JSON.parse(localStorage.getItem(`yt-pl-cache-${playlistId}`));
            if (_c && (_c.name || _c.title)) {
                const label = link.querySelector('.playlist-name');
                if (label) label.innerText = _c.name || _c.title;
                continue; // skip network fetch entirely
            }
        } catch(e) {}

        try {
            let resolvedName = null;
            let playlistData = null;
            
            try { playlistData = await ipcRenderer.invoke('get-yt-playlist', playlistId); } catch(e) {}
            
            if (playlistData && (playlistData.name || playlistData.title)) {
                resolvedName = playlistData.name || playlistData.title;
            } else {
                try {
                    const fallback = await ipcRenderer.invoke('get-yt-playlist-ytdlp', playlistId);
                    if (fallback && (fallback.name || fallback.title)) {
                        resolvedName = fallback.name || fallback.title;
                    }
                } catch(e) {}
            }

            if (resolvedName) {
                const label = link.querySelector('.playlist-name');
                if (label) label.innerText = resolvedName;
            }
        } catch (e) { console.error('Failed to preload playlist name:', playlistId, e); }
    }
}

// ==========================================
// --- FETCH + OPEN YOUTUBE PLAYLIST ---
// ==========================================
async function openPlaylist(playlistId, titleName) {
    const loadId = ++activePlaylistLoadId;
    lockPlaylistSection();
    document.body.classList.remove('player-mode');
    switchView('playlist');
    
    const titleEl = document.getElementById('pl-detail-title');
    const subtitleEl = document.getElementById('pl-subtitle-label');
    const tracklistEl = document.getElementById('playlist-tracklist');
    
    if (titleEl) titleEl.innerText = titleName;
    if (subtitleEl) subtitleEl.innerText = 'YouTube Music Sync';
    tracklistEl.innerHTML = `<div style="padding: 40px; text-align: center; color: var(--dim);"><span class="material-icons-round" style="animation: spin 1s linear infinite;">sync</span> Loading...</div>`;

    let playlistData = null;
    let hasRenderedFromCache = false;
    currentLoadedPlaylist = []; // <--- CLEAR PREVIOUS PLAYLIST DATA!

    // ── STEP 1: INSTANT CACHE RENDER ──
    const _cacheKey = `yt-pl-cache-${playlistId}`;
    try {
        const _cached = JSON.parse(localStorage.getItem(_cacheKey));
        if (_cached && _cached.songs && _cached.songs.length > 0) {
            console.log(`[Cache HIT] Rendering instantly: ${playlistId} — ${_cached.songs.length} songs`);
            playlistData = _cached;
            renderPlaylistUI(playlistData, titleName);
            hasRenderedFromCache = true;
            
            // Show a tiny silent sync indicator instead of the main loading spinner
            if (titleEl) titleEl.innerHTML = `${titleName} <span class="material-icons-round" style="font-size: 16px; color: var(--dim); animation: spin 2s linear infinite; vertical-align: middle;" title="Syncing in background...">sync</span>`;
        }
    } catch(e) {}

    // ── STEP 2: BACKGROUND SYNC (Always fetch fresh data) ──
    try {
        let freshData = await ipcRenderer.invoke('get-yt-playlist', playlistId);
        
        // Fallback to yt-dlp if native fails
        if (!freshData || !freshData.songs || freshData.songs.length === 0) {
            freshData = await ipcRenderer.invoke('get-yt-playlist-ytdlp', playlistId);
        }

        if (freshData && freshData.songs && freshData.songs.length > 0) {
            const resolvedName = freshData.name || freshData.title || titleName || "YouTube Playlist";
            
            const hasMetadataChanged = hasRenderedFromCache && (
                freshData.songs.length !== playlistData.songs.length ||
                freshData.songs.some((s, i) => {
                    const prev = playlistData.songs[i];
                    if (!prev) return true;
                    const prevArtist = prev.artists ? prev.artists.map(a => a.name).join(', ') : '';
                    const newArtist = s.artists ? s.artists.map(a => a.name).join(', ') : '';
                    return s.ytId !== prev.ytId || s.name !== prev.name || newArtist !== prevArtist;
                })
            );

            // Always save fresh data to cache even if user switched to another playlist
            if (!hasRenderedFromCache || hasMetadataChanged) {
                try {
                    localStorage.setItem(_cacheKey, JSON.stringify({
                        name: resolvedName, title: resolvedName,
                        songs: freshData.songs,
                        cachedAt: Date.now()
                    }));
                } catch (cacheErr) {
                    console.warn('[Playlist Cache] Quota full, skipping cache save:', cacheErr);
                }
            }

            // Ignore stale UI updates if user already opened another playlist / Local Favorites
            if (loadId !== activePlaylistLoadId) return currentLoadedPlaylist;

            if (!hasRenderedFromCache || hasMetadataChanged) {
                console.log(`[Sync Complete] Playlist updated! Old: ${playlistData?.songs?.length || 0}, New: ${freshData.songs.length}`);
                renderPlaylistUI(freshData, resolvedName);
                if (typeof showToast === 'function' && hasRenderedFromCache) showToast("🔄 Playlist synced with latest changes!");
            } else {
                // Same track count & metadata, just remove the tiny spinning sync icon
                if (titleEl) titleEl.innerText = resolvedName;
            }
        } else if (loadId === activePlaylistLoadId && !hasRenderedFromCache) {
            // Both fetches failed and we have no cache
            tracklistEl.innerHTML = `<div style="color: #ff4c4c; padding: 20px; text-align: center; font-weight: bold;">Failed to load. Is the playlist private, or did YouTube block access?</div>`;
        }
    } catch (e) {
        if (loadId !== activePlaylistLoadId) return currentLoadedPlaylist;
        if (!hasRenderedFromCache) {
            tracklistEl.innerHTML = `<div style="color: #ff4c4c; padding: 20px; text-align: center;">Network Error while fetching playlist.</div>`;
        } else {
            // Failed in background, but user already has cached view, so just remove the spinner
            if (titleEl) titleEl.innerText = playlistData.name || playlistData.title || titleName;
        }
    }

    return currentLoadedPlaylist;
}

// ── SHARED SONG MAPPER & HEADLESS FETCHER (No UI/view switching!) ──
function mapPlaylistSongs(rawSongs) {
    return rawSongs.map(song => {
        let rawCover = song.thumbnails && song.thumbnails.length > 0 ? song.thumbnails[song.thumbnails.length - 1].url : '';
        let safeCover = rawCover.startsWith('http') ? rawCover : 'https://via.placeholder.com/230';
        let safeArtist = song.artists ? song.artists.map(a => a.name).join(', ') : 'Unknown';
        if (typeof cleanTopicText === 'function') safeArtist = cleanTopicText(safeArtist) || 'Unknown';
        let cleanTitle = typeof smartCleanTitle === 'function' ? smartCleanTitle(song.name, safeArtist) : song.name;
        if (typeof cleanTopicText === 'function') cleanTitle = cleanTopicText(cleanTitle) || song.name;
        return {
            t: cleanTitle, rawTitle: song.name, a: safeArtist, p: '', cover: safeCover,
            isOnline: true, needsAudioStream: true, ytId: song.ytId, isYTPlaylist: true
        };
    });
}

async function fetchPlaylistSongsOnly(playlistId, titleName = 'YouTube Playlist') {
    const _cacheKey = `yt-pl-cache-${playlistId}`;

    // 1. Always sync fresh from YouTube first so newly added songs are included
    if (typeof showToast === 'function') showToast(`⏳ Syncing "${titleName}"...`);

    let freshData = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            freshData = await ipcRenderer.invoke('get-yt-playlist', playlistId);
        } catch (e) {}
        if (!freshData || !freshData.songs || freshData.songs.length === 0) {
            try {
                freshData = await ipcRenderer.invoke('get-yt-playlist-ytdlp', playlistId);
            } catch (e) {}
        }
        if (freshData && Array.isArray(freshData.songs) && freshData.songs.length > 0) break;
        if (attempt === 0) await new Promise(r => setTimeout(r, 800));
    }

    if (freshData && Array.isArray(freshData.songs) && freshData.songs.length > 0) {
        const resolvedName = freshData.name || freshData.title || titleName;
        try {
            localStorage.setItem(_cacheKey, JSON.stringify({
                name: resolvedName, title: resolvedName,
                songs: freshData.songs,
                cachedAt: Date.now()
            }));
        } catch (cacheErr) {
            console.warn('[Playlist Cache] Quota full, skipping cache save:', cacheErr);
        }
        return { name: resolvedName, songs: mapPlaylistSongs(freshData.songs), fromCache: false };
    }

    // 2. Fallback to cache ONLY if YouTube sync failed (offline / blocked)
    try {
        const cached = JSON.parse(localStorage.getItem(_cacheKey));
        if (cached && Array.isArray(cached.songs) && cached.songs.length > 0) {
            if (typeof showToast === 'function') showToast(`⚠ Sync failed — using saved copy of "${titleName}"`);
            return {
                name: cached.name || cached.title || titleName,
                songs: mapPlaylistSongs(cached.songs),
                fromCache: true
            };
        }
    } catch (e) {}

    return null;
}

// ── EXTRACTED HELPER FUNCTION (Add this right below openPlaylist) ──
function renderPlaylistUI(playlistData, titleName) {
    const titleEl = document.getElementById('pl-detail-title');
    const subtitleEl = document.getElementById('pl-subtitle-label');
    const tracklistEl = document.getElementById('playlist-tracklist');
    const countEl = document.getElementById('pl-track-count');

    const resolvedName = playlistData.name || playlistData.title || titleName || "YouTube Playlist";
    if (titleEl) titleEl.innerText = resolvedName;
    if (subtitleEl) subtitleEl.innerText = 'YouTube Music Sync';
    if (countEl) countEl.innerText = playlistData.songs.length;

    currentLoadedPlaylist = mapPlaylistSongs(playlistData.songs);

    if (currentLoadedPlaylist.length > 0 && currentLoadedPlaylist[0].cover) {
        const detailImg = document.getElementById('pl-detail-img');
        if (detailImg) detailImg.src = currentLoadedPlaylist[0].cover;
    }

    let html = '';
    currentLoadedPlaylist.forEach((song, i) => {
        const encodedSong = encodeURIComponent(JSON.stringify(song));
        const coverUrl = song.cover || 'https://via.placeholder.com/40';

        html += `
        <div class="track-row playlist-track-item"
             data-type="history-item"
             data-song="${encodedSong}"
             onclick="playFromPlaylist(${i})"
             oncontextmenu="event.preventDefault()"
             style="display: flex; align-items: center; padding: 10px 15px; border-radius: 8px; border-bottom: 1px solid rgba(255,255,255,0.05); cursor: pointer; transition: background 0.2s;">
            
            <div class="track-num" style="width: 35px; color: var(--dim); text-align: center; font-size: 0.9rem; flex-shrink: 0;">${i + 1}</div>
            
            <img class="lazy-playlist-cover" 
                 src="data:image/gif;base64,R0lGODlhAQABAIAAAMLCwgAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==" 
                 data-src="${coverUrl}" 
                 style="width: 42px; height: 42px; min-width: 42px; border-radius: 6px; object-fit: cover; margin: 0 15px; flex-shrink: 0; box-shadow: 0 4px 8px rgba(0,0,0,0.4);">
            
            <div style="display:flex; flex-direction:column; overflow:hidden; flex-grow: 1; padding-right: 15px;">
                <span style="color:white; font-weight:bold; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; font-size: 1rem;">${song.t}</span>
                <span style="color:var(--dim); font-size:0.85rem; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; margin-top: 2px;">${song.a}</span>
            </div>
            
            <span class="material-icons-round" style="color:var(--dim); font-size:20px; flex-shrink: 0;" onclick="event.stopPropagation(); toggleMenu()">more_horiz</span>
        </div>`;
    });
    tracklistEl.innerHTML = html;

    // Initialize Lazy Loader
    if (!window.playlistImageObserver) {
        window.playlistImageObserver = new IntersectionObserver((entries, observer) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const img = entry.target;
                    const realSrc = img.getAttribute('data-src');
                    if (realSrc) { img.src = realSrc; img.removeAttribute('data-src'); }
                    observer.unobserve(img); 
                }
            });
        }, { root: null, rootMargin: '0px 0px 1500px 0px', threshold: 0 });
    }

    const lazyImages = tracklistEl.querySelectorAll('.lazy-playlist-cover');
    lazyImages.forEach(img => window.playlistImageObserver.observe(img));
}

function playFromPlaylist(index) {
    if (typeof switchQueueMode === 'function') switchQueueMode('playlist');
    queue = [...currentLoadedPlaylist];
    curIdx = index;
    if (typeof plQueue !== 'undefined') plQueue = [...queue];
    if (typeof plIdx !== 'undefined') plIdx = curIdx;
    saveState();
    draw();
    if (typeof switchView === 'function') switchView('player');
    play(index);
}

function playEntirePlaylist() { if (currentLoadedPlaylist.length === 0) return; playFromPlaylist(0); }

function shuffleEntirePlaylist() {
    if (currentLoadedPlaylist.length === 0) return;
    switchQueueMode('playlist');
    queue = [...currentLoadedPlaylist];
    for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [queue[i], queue[j]] = [queue[j], queue[i]];
    }
    curIdx = 0; saveState(); draw(); switchView('player'); play(0);
}

function playSupermixSong(title, artist, cover) {
    const newSong = { t: title, a: artist, p: '', cover: cover, isOnline: true, needsAudioStream: true };
    const insertPos = queue.length === 0 ? 0 : curIdx + 1;
    queue.splice(insertPos, 0, newSong);
    saveState(); draw(); switchView('player'); play(insertPos);
}

// ==========================================
// --- JIOSAAVN PLAYLIST LOADER ---
// ==========================================
async function loadSaavnPlaylist(id, titleName) {
    showToast("Fetching Playlist Tracks...");
    try {
        let res = await fetchWithFallback(`/playlists?id=${id}`);
        let json = await res.json();
        if (json.data && json.data.songs) {
            let mappedSongs = json.data.songs.map(song => {
                let title = (song.name || "Unknown").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
                let artist = song.artists?.primary?.[0]?.name.replace(/&quot;/g, '"').replace(/&amp;/g, '&') || "Unknown";
                let cover = song.image?.length > 0 ? song.image[song.image.length - 1].url : "";
                let dl = song.downloadUrl?.length > 0 ? song.downloadUrl[song.downloadUrl.length - 1].url : "";
                return { t: title, a: artist, cover: cover, p: dl, isOnline: true, needsAudioStream: false };
            }).filter(s => s.p);

            if (mappedSongs.length > 0) {
                if (activeQMode === 'main') { mainQueue = [...queue]; mainIdx = curIdx; }
                activeQMode = 'playlist';
                plQueue = [...mappedSongs];
                plIdx = 0;
                queue = [...mappedSongs];
                curIdx = 0;
                const btnMain = document.getElementById('btn-q-main');
                const btnPl = document.getElementById('btn-q-pl');
                if (btnMain) btnMain.classList.toggle('active', false);
                if (btnPl) btnPl.classList.toggle('active', true);
                draw(); saveState(); switchToPlayerView(); play(0);
                showToast(`Playing ${titleName}!`);
            } else showToast("No playable tracks in this playlist.");
        }
    } catch (e) { showToast("Failed to load playlist."); }
}

// ==========================================
// --- SIDEBAR PLAYLIST RENDERER ---
// ==========================================
let draggedPlaylistIdx = null;
let playlistAutoScrollRaf = null;
let playlistAutoScrollSpeed = 0;

function stopPlaylistAutoScroll() {
    playlistAutoScrollSpeed = 0;
    if (playlistAutoScrollRaf) {
        cancelAnimationFrame(playlistAutoScrollRaf);
        playlistAutoScrollRaf = null;
    }
    const container = document.getElementById('sidebar-playlists');
    if (container) container.classList.remove('drag-wall-top', 'drag-wall-bottom');
}

function updatePlaylistScrollWalls(container) {
    if (!container) return;
    const atTop = container.scrollTop <= 1;
    const atBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
    container.classList.toggle('drag-wall-top', atTop && playlistAutoScrollSpeed < 0);
    container.classList.toggle('drag-wall-bottom', atBottom && playlistAutoScrollSpeed > 0);
}

function runPlaylistAutoScroll() {
    const container = document.getElementById('sidebar-playlists');
    if (!container || draggedPlaylistIdx === null || playlistAutoScrollSpeed === 0) {
        playlistAutoScrollRaf = null;
        return;
    }
    container.scrollTop += playlistAutoScrollSpeed;
    updatePlaylistScrollWalls(container);
    playlistAutoScrollRaf = requestAnimationFrame(runPlaylistAutoScroll);
}

function clearPlaylistDragHighlights() {
    document.querySelectorAll('#sidebar-playlists .playlist-link').forEach(el => {
        el.style.boxShadow = '';
    });
}

function playlistDragStart(e, idx) {
    draggedPlaylistIdx = idx;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-yt-playlist-idx', String(idx));
    const sec = document.querySelector('.playlist-section');
    if (sec) sec.classList.add('dragging-playlist');
    setTimeout(() => { e.currentTarget.style.opacity = '0.35'; }, 0);
}

function playlistDragEnd(e) {
    if (e && e.currentTarget) e.currentTarget.style.opacity = '1';
    draggedPlaylistIdx = null;
    stopPlaylistAutoScroll();
    clearPlaylistDragHighlights();
    const sec = document.querySelector('.playlist-section');
    if (sec) sec.classList.remove('dragging-playlist');
}

function playlistDragOver(e) {
    if (draggedPlaylistIdx === null) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    const container = document.getElementById('sidebar-playlists');
    if (container && container.scrollHeight > container.clientHeight) {
        const cRect = container.getBoundingClientRect();
        const edge = 52;
        if (e.clientY < cRect.top + edge) {
            const strength = Math.min(1, (cRect.top + edge - e.clientY) / edge);
            playlistAutoScrollSpeed = -(2 + strength * 8);
            if (!playlistAutoScrollRaf) playlistAutoScrollRaf = requestAnimationFrame(runPlaylistAutoScroll);
        } else if (e.clientY > cRect.bottom - edge) {
            const strength = Math.min(1, (e.clientY - (cRect.bottom - edge)) / edge);
            playlistAutoScrollSpeed = 2 + strength * 8;
            if (!playlistAutoScrollRaf) playlistAutoScrollRaf = requestAnimationFrame(runPlaylistAutoScroll);
        } else {
            playlistAutoScrollSpeed = 0;
        }
        updatePlaylistScrollWalls(container);
    }

    clearPlaylistDragHighlights();
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.boxShadow = e.clientY > rect.top + rect.height / 2
        ? '0 2px 0 var(--accent)' : '0 -2px 0 var(--accent)';
}

function playlistDragLeave(e) {
    e.currentTarget.style.boxShadow = '';
}

function playlistDrop(e, targetIdx) {
    if (draggedPlaylistIdx === null) return;
    e.preventDefault();
    e.stopPropagation();
    clearPlaylistDragHighlights();
    const from = draggedPlaylistIdx;
    const rect = e.currentTarget.getBoundingClientRect();
    let insertAt = targetIdx;
    if (e.clientY > rect.top + rect.height / 2) insertAt++;
    if (from < insertAt) insertAt--;

    draggedPlaylistIdx = null;
    stopPlaylistAutoScroll();
    const sec = document.querySelector('.playlist-section');
    if (sec) sec.classList.remove('dragging-playlist');

    if (from === insertAt) {
        renderSidebarPlaylists();
        return;
    }
    let saved = JSON.parse(localStorage.getItem('customYTPlaylists') || '[]');
    if (from < 0 || from >= saved.length) return;
    const [moved] = saved.splice(from, 1);
    saved.splice(Math.max(0, Math.min(insertAt, saved.length)), 0, moved);
    localStorage.setItem('customYTPlaylists', JSON.stringify(saved));
    renderSidebarPlaylists();
}

function renderSidebarPlaylists() {
    const container = document.getElementById('sidebar-playlists');
    if (!container) return;

    let html = `
        <div class="menu-item playlist-link"
             data-type="local-playlist-card"
             onclick="openLocalPlaylist()"
             oncontextmenu="event.preventDefault(); showLocalPlaylistCtx(event)">
            <span class="material-icons-round" style="color:#4cc2ff">favorite</span>
            <span class="playlist-name" style="font-weight:bold;color:white;">Local Favorites</span>
        </div>
    `;

    let saved = JSON.parse(localStorage.getItem('customYTPlaylists') || '[]');
    saved.forEach((pl, idx) => {
        let safeTitle = pl.title.replace(/'/g, "\\'").replace(/"/g, '&quot;');
        let safeId = pl.id;
        html += `
        <div style="display:flex;justify-content:space-between;align-items:center;padding-right:10px;gap:8px;"
             class="menu-item playlist-link"
             draggable="true"
             onclick="fetchYTPlaylist('${safeId}', '${safeTitle}')"
             ondragstart="playlistDragStart(event, ${idx})"
             ondragend="playlistDragEnd(event)"
             ondragover="playlistDragOver(event)"
             ondragleave="playlistDragLeave(event)"
             ondrop="playlistDrop(event, ${idx})"
             data-type="sidebar-yt-playlist"
             data-index="${idx}"
             data-id="${safeId}"
             data-title="${safeTitle}"
             oncontextmenu="event.preventDefault(); showSidebarPlaylistCtx(event, '${safeId}', '${safeTitle}')">
            <a style="flex:1;min-width:0;cursor:inherit;display:flex;align-items:center;gap:10px;overflow:hidden;">
                <span class="material-icons-round" style="color:#ff0000">play_circle</span>
                <span class="playlist-name" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${pl.title}</span>
            </a>
            <span class="material-icons-round" style="color:var(--dim);cursor:pointer;font-size:14px;flex-shrink:0;"
                  onclick="event.stopPropagation();removePlaylist('${pl.id}')" title="Remove">close</span>
        </div>`;
    });

    container.innerHTML = html;

    // Container-level dragover/drop so dragging past the very top/bottom edge still scrolls & snaps cleanly to ends
    if (!container.dataset.plDragBound) {
        container.dataset.plDragBound = '1';
        container.addEventListener('dragover', (e) => {
            if (draggedPlaylistIdx === null) return;
            e.preventDefault();
            e.stopPropagation();
            if (container.scrollHeight > container.clientHeight) {
                const cRect = container.getBoundingClientRect();
                const edge = 52;
                if (e.clientY < cRect.top + edge) {
                    playlistAutoScrollSpeed = -8;
                    if (!playlistAutoScrollRaf) playlistAutoScrollRaf = requestAnimationFrame(runPlaylistAutoScroll);
                } else if (e.clientY > cRect.bottom - edge) {
                    playlistAutoScrollSpeed = 8;
                    if (!playlistAutoScrollRaf) playlistAutoScrollRaf = requestAnimationFrame(runPlaylistAutoScroll);
                }
                updatePlaylistScrollWalls(container);
            }
        });
        container.addEventListener('drop', (e) => {
            if (draggedPlaylistIdx === null) return;
            e.preventDefault();
            e.stopPropagation();
            const cRect = container.getBoundingClientRect();
            const savedList = JSON.parse(localStorage.getItem('customYTPlaylists') || '[]');
            if (savedList.length === 0) return;
            const dropAtEnd = e.clientY >= cRect.top + cRect.height / 2;
            const from = draggedPlaylistIdx;
            const targetIdx = dropAtEnd ? savedList.length - 1 : 0;
            draggedPlaylistIdx = null;
            stopPlaylistAutoScroll();
            clearPlaylistDragHighlights();
            const sec = document.querySelector('.playlist-section');
            if (sec) sec.classList.remove('dragging-playlist');
            if (from === targetIdx) { renderSidebarPlaylists(); return; }
            const [moved] = savedList.splice(from, 1);
            savedList.splice(targetIdx, 0, moved);
            localStorage.setItem('customYTPlaylists', JSON.stringify(savedList));
            renderSidebarPlaylists();
        });
    }
}

// REPLACE showSidebarPlaylistCtx entirely:
function showSidebarPlaylistCtx(e, id, title) {
    const menu = document.getElementById('custom-context-menu');
    if (!menu) return;
    const safeTitle = title.replace(/'/g, "\\'");
    menu.innerHTML = `
        <div class="context-item" onclick="fetchYTPlaylist('${id}', '${safeTitle}')"><span class="material-icons-round">play_circle</span> Open Playlist</div>
        <div class="context-item" onclick="queuePlaylistFromSidebar('${id}', '${safeTitle}', 'next')"><span class="material-icons-round">queue_play_next</span> Play Next</div>
        <div class="context-item" onclick="queuePlaylistFromSidebar('${id}', '${safeTitle}', 'bottom')"><span class="material-icons-round">add_to_queue</span> Add to Bottom</div>
        <div class="context-item" onclick="removePlaylist('${id}'); document.getElementById('custom-context-menu').style.display='none';"><span class="material-icons-round">delete_outline</span> Remove</div>
    `;
    const menuHeight = 140;
    let yPos = e.pageY;
    if (yPos + menuHeight > window.innerHeight) yPos = window.innerHeight - menuHeight;
    menu.style.left = `${e.pageX}px`;
    menu.style.top = `${yPos}px`;
    menu.style.display = 'block';
}

window.queuePlaylistFromSidebar = async function(id, title, pos) {
    const menu = document.getElementById('custom-context-menu');
    if (menu) menu.style.display = 'none';

    try {
        const result = await fetchPlaylistSongsOnly(id, title);
        if (!result || !result.songs || result.songs.length === 0) {
            if (typeof showToast === 'function') showToast(`❌ Couldn't load "${title}".`);
            return;
        }

        if (pos === 'next') {
            queue.splice(curIdx + 1, 0, ...result.songs);
            if (typeof showToast === 'function') showToast(`✅ ${result.songs.length} tracks from "${result.name}" — Play Next!`);
        } else {
            queue.push(...result.songs);
            if (typeof showToast === 'function') showToast(`✅ ${result.songs.length} tracks from "${result.name}" added to bottom!`);
        }

        draw();
        saveState();
    } catch (e) {
        console.error("Failed to queue playlist:", e);
        if (typeof showToast === 'function') showToast(`❌ Couldn't load "${title}".`);
    }
}

function showLocalPlaylistCtx(e) {
    const menu = document.getElementById('custom-context-menu');
    if (!menu) return;
    let localPl = JSON.parse(localStorage.getItem('myLocalPlaylist') || '[]');
    menu.innerHTML = `
        <div class="context-item" onclick="openLocalPlaylist()"><span class="material-icons-round">playlist_play</span> Open Playlist (${localPl.length} tracks)</div>
        <div class="context-item" onclick="playAllLocalFavorites()"><span class="material-icons-round">play_arrow</span> Play All</div>
        <div class="context-item" onclick="localStorage.removeItem('myLocalPlaylist'); showToast('Local Favorites cleared'); document.getElementById('custom-context-menu').style.display='none'; if (document.getElementById('pl-detail-title')?.innerText === 'Local Favorites') openLocalPlaylist();"><span class="material-icons-round">delete_sweep</span> Clear All Favorites</div>
    `;
    const menuHeight = 140;
    let yPos = e.pageY;
    if (yPos + menuHeight > window.innerHeight) yPos = window.innerHeight - menuHeight;
    menu.style.left = `${e.pageX}px`;
    menu.style.top = `${yPos}px`;
    menu.style.display = 'block';
}

function removePlaylist(id) {
    let saved = JSON.parse(localStorage.getItem('customYTPlaylists') || '[]');
    saved = saved.filter(p => p.id !== id);
    localStorage.setItem('customYTPlaylists', JSON.stringify(saved));
    renderSidebarPlaylists();
}

// ==========================================
// --- LOCAL FAVORITES PLAYLIST ---
// ==========================================
const LOCAL_FAV_ICON_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">' +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0%" stop-color="#193b52"/><stop offset="100%" stop-color="#0b1c29"/></linearGradient></defs>' +
    '<rect width="240" height="240" rx="28" fill="url(#g)"/>' +
    '<path d="M120 192s-62-39.4-62-84c0-20.4 16.2-36 36-36 11.4 0 21.8 5.6 26 14.4 4.2-8.8 14.6-14.4 26-14.4 19.8 0 36 15.6 36 36 0 44.6-62 84-62 84z" fill="#4cc2ff"/>' +
    '</svg>'
);

window.openLocalPlaylist = function () {
    ++activePlaylistLoadId;
    lockPlaylistSection();
    document.body.classList.remove('player-mode');
    if (typeof switchView === 'function') switchView('playlist');

    const titleEl = document.getElementById('pl-detail-title');
    const subtitleEl = document.getElementById('pl-subtitle-label');
    const countEl = document.getElementById('pl-track-count');
    const detailImg = document.getElementById('pl-detail-img');
    const tracklistEl = document.getElementById('playlist-tracklist');

    const localPl = JSON.parse(localStorage.getItem('myLocalPlaylist') || '[]');
    currentLoadedPlaylist = [...localPl];

    if (titleEl) titleEl.innerText = 'Local Favorites';
    if (subtitleEl) subtitleEl.innerText = 'Saved Songs';
    if (countEl) countEl.innerText = localPl.length;
    if (detailImg) detailImg.src = LOCAL_FAV_ICON_SVG;

    if (!tracklistEl) return;

    if (localPl.length === 0) {
        tracklistEl.innerHTML = `<div style="color:var(--dim); padding: 40px; text-align: center; font-size: 1rem;">No favorites saved yet. Click ⋮ → Save to Playlist or right-click any song!</div>`;
        return;
    }

    let html = '';
    localPl.forEach((song, i) => {
        const encodedSong = encodeURIComponent(JSON.stringify(song));
        const hasOnlineCover = song.cover && song.cover.startsWith('http');
        const safeTitle = (typeof cleanTopicText === 'function' ? cleanTopicText(song.t || 'Unknown') : (song.t || 'Unknown')).replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const safeArtist = (typeof cleanTopicText === 'function' ? cleanTopicText(song.a || 'Unknown Artist') : (song.a || 'Unknown Artist')).replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const imgId = `fav-cover-${i}`;
        const coverHtml = hasOnlineCover
            ? `<img src="${song.cover}" style="width: 42px; height: 42px; min-width: 42px; border-radius: 6px; object-fit: cover; margin: 0 15px; flex-shrink: 0; box-shadow: 0 4px 8px rgba(0,0,0,0.4);">`
            : `<div id="${imgId}" style="width: 42px; height: 42px; min-width: 42px; border-radius: 6px; background: rgba(76,194,255,0.12); display: flex; align-items: center; justify-content: center; margin: 0 15px; flex-shrink: 0;"><span class="material-icons-round" style="color:#4cc2ff; font-size:20px;">music_note</span></div>`;

        html += `
        <div class="track-row playlist-track-item"
             data-type="history-item"
             data-local-fav-idx="${i}"
             data-song="${encodedSong}"
             onclick="playFromPlaylist(${i})"
             style="display: flex; align-items: center; padding: 10px 15px; border-radius: 8px; border-bottom: 1px solid rgba(255,255,255,0.05); cursor: pointer; transition: background 0.2s;">
            <div class="track-num" style="width: 35px; color: var(--dim); text-align: center; font-size: 0.9rem; flex-shrink: 0;">${i + 1}</div>
            ${coverHtml}
            <div style="display:flex; flex-direction:column; overflow:hidden; flex-grow: 1; padding-right: 15px;">
                <span style="color:white; font-weight:bold; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; font-size: 1rem;">${safeTitle}</span>
                <span style="color:var(--dim); font-size:0.85rem; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; margin-top: 2px;">${safeArtist}</span>
            </div>
            <span class="material-icons-round" style="color:${song.isOnline ? '#4cc2ff' : '#ffcd43'}; font-size:18px; flex-shrink: 0; margin-right: 10px;" title="${song.isOnline ? 'Online Stream' : 'Local File'}">${song.isOnline ? 'cloud' : 'folder'}</span>
        </div>`;
    });
    tracklistEl.innerHTML = html;

    // Extract embedded cover art for local MP3 favorites lazily
    localPl.forEach((song, i) => {
        if (!song.isOnline && song.p && typeof extractHistoryLocalArt === 'function') {
            extractHistoryLocalArt(song.p, `fav-cover-${i}`);
        }
    });
};

window.playAllLocalFavorites = function () {
    const localPl = JSON.parse(localStorage.getItem('myLocalPlaylist') || '[]');
    if (localPl.length === 0) {
        if (typeof showToast === 'function') showToast("Your Local Favorites is empty!");
        return;
    }
    currentLoadedPlaylist = [...localPl];
    const menu = document.getElementById('custom-context-menu');
    if (menu) menu.style.display = 'none';
    playFromPlaylist(0);
};

window.removeFromLocalFavorites = function (index) {
    let localPl = JSON.parse(localStorage.getItem('myLocalPlaylist') || '[]');
    if (index >= 0 && index < localPl.length) {
        const [removed] = localPl.splice(index, 1);
        localStorage.setItem('myLocalPlaylist', JSON.stringify(localPl));
        if (typeof showToast === 'function') showToast(`🗑️ Removed "${removed.t || 'Song'}" from Local Favorites`);
    }
    const menu = document.getElementById('custom-context-menu');
    if (menu) menu.style.display = 'none';
    if (document.getElementById('pl-detail-title')?.innerText === 'Local Favorites') {
        openLocalPlaylist();
    }
};



// ==========================================
// --- SMART YOUTUBE TITLE CLEANER ---
// ==========================================
function smartCleanTitle(rawTitle, rawArtist) {
    let title = rawTitle;
    title = title.replace(/\[.*?\]|\(.*?\)/g, ' ');
    title = title.replace(/\b(official|video|audio|lyric|lyrics|remastered|4k|hd|hq|live|cover|remix|ft|feat|featuring|prod|music)\b/ig, ' ');
    title = title.replace(/[^\p{L}\p{N}\s]/gu, ' ');
    let mainArtist = rawArtist.split(',')[0].trim();
    if (mainArtist && mainArtist.toLowerCase() !== "unknown artist") {
        let artistParts = mainArtist.split(' ');
        artistParts.forEach(part => {
            if (part.length > 2) {
                let partRegex = new RegExp(`\\b${part}\\b`, 'ig');
                title = title.replace(partRegex, ' ');
            }
        });
    }
    return title.replace(/\s+/g, ' ').trim();
}

function getTopArtistsFromQueue() {
    if (queue.length === 0) return [];
    let counts = {};
    queue.forEach(s => {
        if (!s.a || s.a === 'Unknown') return;
        let artists = s.a.split(',').map(a => a.trim());
        artists.forEach(a => counts[a] = (counts[a] || 0) + 1);
    });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(e => e[0]);
}

// ==========================================
// --- PLAYLIST UI HOVER LOCK ---
// ==========================================
let playlistLockTimer;

function lockPlaylistSection() {
    const plSection = document.getElementById('my-library-section');
    if (!plSection) return;
    plSection.classList.add('locked-open');
    clearTimeout(playlistLockTimer);
    playlistLockTimer = setTimeout(() => {
        plSection.classList.remove('locked-open');
    }, 10000);
}

// ==========================================
// --- SMART LISTENING HISTORY ENGINE ---
// ==========================================
function dedupeHistoryList(rawHistory) {
    const cleaned = [];
    const seenKeys = new Set();
    const seenYtIds = new Set();
    for (let i = 0; i < rawHistory.length; i++) {
        const s = rawHistory[i];
        if (!s) continue;
        const taKey = ((s.t || '').trim().toLowerCase() + '::' + (s.a || '').trim().toLowerCase());
        const key = s.isOnline ? ('online::' + taKey) : ('local::' + (s.p || taKey));
        if (seenKeys.has(key)) continue;
        if (s.ytId && seenYtIds.has(s.ytId)) continue;
        seenKeys.add(key);
        if (s.ytId) seenYtIds.add(s.ytId);
        cleaned.push(s);
    }
    return cleaned;
}

function addToHistory(song) {
    if (!song) return;
    let history = JSON.parse(localStorage.getItem('playHistory') || '[]');
    
    // Strip base64 cover art to prevent localStorage bloat and stamp freshness for trusted ytId reuse
    const safeSong = Object.assign({}, song, { savedAt: Date.now(), histVer: 2 });
    if (safeSong.cover && safeSong.cover.startsWith('data:')) delete safeSong.cover;
    
    // Prepend newest play, then deduplicate strictly (keeps newest entry)
    history.unshift(safeSong);
    history = dedupeHistoryList(history);
    
    if (history.length > 500) history = history.slice(0, 500);
    try {
        localStorage.setItem('playHistory', JSON.stringify(history));
    } catch (e) {
        // If still too large, trim history to fit
        history = history.slice(0, 250);
        try { localStorage.setItem('playHistory', JSON.stringify(history)); } catch (e2) {}
    }
    
    if (document.getElementById('view-history') && document.getElementById('view-history').classList.contains('active')) {
        if (typeof renderHistoryView === 'function') renderHistoryView();
    }
}

function openHistoryView() {
    const histView = document.getElementById('view-history');
    if (histView && histView.classList.contains('active')) {
        switchToHomeView();
        return;
    }
    document.body.classList.add('home-mode');
    document.body.classList.remove('player-mode', 'immersive');
    switchView('history');
    renderHistoryView();
    const histBtnIcon = document.querySelector('.top-nav-bar button .material-icons-round');
    if (histBtnIcon && histBtnIcon.innerText === 'history') {
        histBtnIcon.style.animation = 'none';
        void histBtnIcon.offsetWidth;
        histBtnIcon.style.animation = 'spin-once 0.5s cubic-bezier(0.4, 0, 0.2, 1)';
    }
}

function renderHistoryView() {
    const container = document.getElementById('history-list');
    if (!container) return;
    let history = JSON.parse(localStorage.getItem('playHistory') || '[]');
    const deduped = dedupeHistoryList(history);
    if (deduped.length !== history.length) {
        history = deduped;
        try { localStorage.setItem('playHistory', JSON.stringify(history)); } catch (e) {}
    }
    if (history.length === 0) {
        container.innerHTML = `<div style="color:var(--dim); padding: 50px; text-align: center; font-size: 1.2rem;">No history yet. Start playing some tracks!</div>`;
        return;
    }
    let html = '';
    history.forEach((s, i) => {
        // Unique ID for each image container so we can inject the art asynchronously
        let imgId = `hist-cover-${i}`;
        
        let coverHtml = '';
        if (s.isOnline && s.cover) {
            coverHtml = `<img src="${s.cover}" style="width: 45px !important; height: 45px !important; min-width: 45px !important; border-radius: 6px; object-fit: cover; flex-shrink: 0 !important; box-shadow: 0 4px 10px rgba(0,0,0,0.5);">`;
        } else {
            // Placeholder template container that we will swap out via jsmediatags
            coverHtml = `<div id="${imgId}" style="width: 45px !important; height: 45px !important; min-width: 45px !important; border-radius: 6px; background: rgba(255,255,255,0.05); display: flex; align-items: center; justify-content: center; flex-shrink: 0 !important;"><span class="material-icons-round" style="color:var(--dim);">music_note</span></div>`;
        }

        const escapeHtmlText = (str) => String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        let safeTitle = s.t ? escapeHtmlText(typeof cleanTopicText === 'function' ? cleanTopicText(s.t) : s.t) : 'Unknown';
        let safeArtist = s.a ? escapeHtmlText(typeof cleanTopicText === 'function' ? cleanTopicText(s.a) : s.a) : 'Unknown Artist';
        let safeLocalPath = !s.isOnline && s.p ? escapeHtmlText(s.p) : '';
        let encodedSong = encodeURIComponent(JSON.stringify(s));
        
        html += `
        <div class="track-row" data-type="history-item" data-is-history="true" data-song="${encodedSong}" data-local-path="${safeLocalPath}" data-img-id="${imgId}" onclick="playFromHistory(${i})" style="display: flex !important; flex-direction: row !important; align-items: center !important; padding: 10px 15px !important; border-radius: 8px; cursor: pointer; border-bottom: 1px solid rgba(255,255,255,0.05);">
            <div style="width: 30px !important; min-width: 30px !important; text-align: left !important; color: var(--dim) !important; font-size: 0.9rem !important; flex-shrink: 0 !important; margin: 0 !important; padding: 0 !important;">${i + 1}</div>
            ${coverHtml}
            <div style="display: flex !important; flex-direction: column !important; overflow: hidden !important; flex-grow: 1 !important; margin-left: 15px !important; margin-right: 15px !important; padding: 0 !important;">
                <div style="color: white !important; font-size: 1rem !important; font-weight: bold !important; white-space: nowrap !important; text-overflow: ellipsis !important; overflow: hidden !important; margin: 0 !important; padding: 0 !important;">${safeTitle}</div>
                <div style="color: var(--dim) !important; font-size: 0.85rem !important; white-space: nowrap !important; text-overflow: ellipsis !important; overflow: hidden !important; margin: 2px 0 0 0 !important; padding: 0 !important;">${safeArtist}</div>
            </div>
            <div class="history-type-btn" role="button" tabindex="0" aria-label="Remove from history" title="Remove from history" onclick="event.stopPropagation(); removeFromHistory(${i})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();removeFromHistory(${i});}">
                <span class="material-icons-round history-type-icon" style="color:${s.isOnline ? '#4cc2ff' : '#ffcd43'} !important;">${s.isOnline ? 'cloud' : 'folder'}</span>
                <span class="material-icons-round history-remove-icon">close</span>
            </div>
        </div>`;
    });
    container.innerHTML = html;

    // Use IntersectionObserver to prioritize visible album art
    if (window.historyArtObserver) {
        window.historyArtObserver.disconnect();
    }
    window.historyArtObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const path = entry.target.getAttribute('data-local-path');
                const imgId = entry.target.getAttribute('data-img-id');
                if (path && imgId) {
                    // Start extracting
                    if (typeof extractHistoryLocalArt === 'function') {
                        extractHistoryLocalArt(path, imgId);
                    }
                    // Stop observing this element so we don't extract again
                    observer.unobserve(entry.target);
                    // Clear path so it isn't triggered again
                    entry.target.removeAttribute('data-local-path');
                }
            }
        });
    }, {
        root: document.getElementById('view-history'),
        rootMargin: '100px 0px', // Preload a bit before they scroll into view
        threshold: 0.1
    });

    // Observe all rows that have a local path
    const rows = container.querySelectorAll('.track-row[data-local-path]:not([data-local-path=""])');
    rows.forEach(row => window.historyArtObserver.observe(row));
}

const localArtCache = new Map();

function applyLocalArtTag(targetEl, base64Url) {
    if (!targetEl || !targetEl.isConnected) return;
    const sz = targetEl.style.width || '45px';
    const margin = targetEl.style.margin ? ` margin: ${targetEl.style.margin};` : '';
    targetEl.outerHTML = `<img src="${base64Url}" style="width: ${sz} !important; height: ${sz} !important; min-width: ${sz} !important; border-radius: 6px; object-fit: cover; flex-shrink: 0 !important;${margin} box-shadow: 0 4px 10px rgba(0,0,0,0.5);">`;
}

function extractHistoryLocalArt(filePath, targetElementId) {
    if (!filePath || !targetElementId) return;
    const targetEl = document.getElementById(targetElementId);
    if (!targetEl) return;

    if (localArtCache.has(filePath)) {
        const cached = localArtCache.get(filePath);
        if (cached) applyLocalArtTag(targetEl, cached);
        return;
    }

    if (!window.jsmediatags) return;

    fetch(encodeURI(`file://${filePath.replace(/\\/g, '/')}`).replace(/#/g, '%23').replace(/\?/g, '%3F'))
        .then(res => res.blob())
        .then(blob => {
            window.jsmediatags.read(blob, {
                onSuccess: function (tag) {
                    const picture = tag.tags && tag.tags.picture;
                    if (!picture) {
                        localArtCache.set(filePath, null);
                        return;
                    }
                    let b64 = "";
                    const bytes = new Uint8Array(picture.data);
                    for (let i = 0; i < bytes.byteLength; i++) {
                        b64 += String.fromCharCode(bytes[i]);
                    }
                    const base64Url = "data:" + picture.format + ";base64," + window.btoa(b64);
                    if (localArtCache.size > 150) {
                        localArtCache.delete(localArtCache.keys().next().value);
                    }
                    localArtCache.set(filePath, base64Url);
                    const freshTarget = document.getElementById(targetElementId);
                    if (freshTarget) applyLocalArtTag(freshTarget, base64Url);
                },
                onError: function() {
                    localArtCache.set(filePath, null);
                }
            });
        }).catch(() => {});
}

function clearHistory() {
    if (confirm("Are you sure you want to delete your entire listening history?")) {
        localStorage.removeItem('playHistory');
        renderHistoryView();
        if (typeof showToast === 'function') showToast("History cleared! 🧹");
    }
}

function removeFromHistory(index) {
    const history = JSON.parse(localStorage.getItem('playHistory') || '[]');
    if (index < 0 || index >= history.length) return;
    const removed = history.splice(index, 1)[0];
    try {
        localStorage.setItem('playHistory', JSON.stringify(history));
    } catch (e) {}
    const histView = document.getElementById('view-history');
    const prevScroll = histView ? histView.scrollTop : 0;
    renderHistoryView();
    if (histView) histView.scrollTop = prevScroll;
    if (typeof showToast === 'function') {
        const label = removed && removed.t ? (typeof cleanTopicText === 'function' ? cleanTopicText(removed.t) : removed.t) : 'track';
        showToast(`Removed "${label}" from history`);
    }
}

const HISTORY_YTID_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function sanitizeHistorySong(song) {
    if (!song) return null;
    const copy = Object.assign({}, song);
    // Trust verified ytId from this app version for 30 days (instant replay, zero search!)
    // Re-resolve only if it's an old entry, older than 30 days, or a JioSaavn fallback
    if (copy.isOnline) {
        const isFreshTrusted = copy.ytId
            && copy.histVer === 2
            && !copy.isJioSaavnFallback
            && typeof copy.savedAt === 'number'
            && (Date.now() - copy.savedAt) < HISTORY_YTID_MAX_AGE_MS;
        if (!isFreshTrusted) {
            copy.ytId = null;
            copy.p = '';
            copy.needsAudioStream = true;
            copy.isYTPlaylist = false;
            copy.isJioSaavnFallback = false;
        }
    }
    return copy;
}

function playFromHistory(index) {
    const history = JSON.parse(localStorage.getItem('playHistory') || '[]');
    const song = sanitizeHistorySong(history[index]);
    if (!song) return;
    const insertPos = queue.length === 0 ? 0 : curIdx + 1;
    queue.splice(insertPos, 0, song);
    draw(); saveState(); switchToPlayerView(); play(insertPos);
}

function playFromHistorySearch(encodedSong, targetId) {
    const song = sanitizeHistorySong(JSON.parse(decodeURIComponent(encodedSong)));
    if (!song) return;
    const insertPos = queue.length === 0 ? 0 : curIdx + 1;
    queue.splice(insertPos, 0, song);
    const searchInputs = ['sidebar-search', 'imm-search'];
    searchInputs.forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    const resultsDivs = ['sidebar-search-results', 'imm-search-results'];
    resultsDivs.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
    draw(); saveState(); switchToPlayerView(); play(insertPos);
}

// ==========================================
// --- AI USER MODEL (TASTE PROFILER) ---
// ==========================================
const INVALID_ARTISTS_PL = new Set(['', 'unknown', 'unknown artist']);

function buildTimeBucketMap() {
    return { Morning: 0, Afternoon: 0, Evening: 0, 'Late Night': 0 };
}

function getDefaultAiModel() {
    return { songs: {}, artists: {} };
}

function loadAiUserModel() {
    try {
        const parsed = JSON.parse(localStorage.getItem('ai_user_model') || '{}');
        return { songs: parsed.songs || {}, artists: parsed.artists || {} };
    } catch (e) { return getDefaultAiModel(); }
}

function saveAiUserModel() {
    localStorage.setItem('ai_user_model', JSON.stringify(aiUserModel));
}

function getSongModelKey(song) {
    if (!song) return '';
    return (song.ytId || song.id || song.p || `${sanitizeArtistName(song.a)}::${normalizeMatchString(song.t)}`).toString();
}

function getTimeBucket(date = new Date()) {
    const hour = date.getHours();
    if (hour >= 5 && hour < 12) return 'Morning';
    if (hour >= 12 && hour < 17) return 'Afternoon';
    if (hour >= 17 && hour < 22) return 'Evening';
    return 'Late Night';
}

function ensureSongStats(song) {
    const key = getSongModelKey(song);
    if (!key) return null;
    if (!aiUserModel.songs[key]) {
        aiUserModel.songs[key] = {
            title: decodeHtmlText(song.t),
            artist: sanitizeArtistName(song.a),
            play_count: 0,
            skip_rate: 0,
            time_of_day: buildTimeBucketMap()
        };
    }
    return aiUserModel.songs[key];
}

function ensureArtistStats(artist) {
    const cleanArtist = sanitizeArtistName(artist);
    if (!cleanArtist) return null;
    if (!aiUserModel.artists[cleanArtist]) {
        aiUserModel.artists[cleanArtist] = {
            play_count: 0,
            skip_rate: 0,
            artist_affinity: 0,
            time_of_day: buildTimeBucketMap()
        };
    }
    return aiUserModel.artists[cleanArtist];
}

function startListeningSession(song) {
    if (!song) return;
    currentListenSession = {
        key: getSongModelKey(song),
        song: { t: song.t, a: song.a, p: song.p, ytId: song.ytId, id: song.id },
        bucket: getTimeBucket(),
        startTime: audio.currentTime || 0
    };
}

function finalizeListeningSession(reason = 'switch') {
    if (!currentListenSession) return;
    const listenedMs = Math.max(0, ((audio.currentTime || 0) - currentListenSession.startTime) * 1000);
    const songStats = ensureSongStats(currentListenSession.song);
    const artistStats = ensureArtistStats(currentListenSession.song.a);
    const shouldCountBucket = listenedMs >= 5000 || reason === 'completed' || reason === 'skipped';
    if (artistStats) {
        artistStats.artist_affinity += listenedMs;
        if (shouldCountBucket) artistStats.time_of_day[currentListenSession.bucket] += 1;
        if (reason === 'completed') artistStats.play_count += 1;
        if (reason === 'skipped') artistStats.skip_rate += 1;
    }
    if (songStats) {
        if (shouldCountBucket) songStats.time_of_day[currentListenSession.bucket] += 1;
        if (reason === 'completed') songStats.play_count += 1;
        if (reason === 'skipped') songStats.skip_rate += 1;
    }
    saveAiUserModel();
    currentListenSession = null;
}

window.addYTPlaylistToQueue = async function(playlistId, playlistTitleOrPosition, position) {
    // Handle old 2-param calls from renderer.js: addYTPlaylistToQueue(id, 'next')
    // AND new 3-param calls from sidebar menu: addYTPlaylistToQueue(id, title, 'next')
    let playlistTitle, pos;
    if (position === undefined) {
        // Old call style — 2nd arg IS the position
        pos = playlistTitleOrPosition;
        playlistTitle = 'YouTube Playlist';
    } else {
        // New call style — 2nd arg is title, 3rd is position
        playlistTitle = playlistTitleOrPosition;
        pos = position;
    }

    const menu = document.getElementById('custom-context-menu');
    if (menu) menu.style.display = 'none';

    let songs = null;
    let resolvedTitle = playlistTitle;

    if (playlistId === 'temp') {
        songs = currentLoadedPlaylist && currentLoadedPlaylist.length > 0 ? [...currentLoadedPlaylist] : null;
    } else {
        const result = await fetchPlaylistSongsOnly(playlistId, playlistTitle);
        if (result && result.songs && result.songs.length > 0) {
            songs = result.songs;
            resolvedTitle = result.name || playlistTitle;
        }
    }

    if (!songs || songs.length === 0) {
        showToast(`❌ Couldn't load "${playlistTitle}".`);
        return;
    }

    if (pos === 'next') {
        queue.splice(curIdx + 1, 0, ...songs);
        showToast(`✅ ${songs.length} tracks — Play Next!`);
    } else {
        queue.push(...songs);
        showToast(`✅ ${songs.length} tracks added to bottom!`);
    }

    draw();
    saveState();
};

// ==========================================
// --- LOCAL PLAYLIST SEARCH FILTER ---
// ==========================================
window.togglePlaylistSearch = function(event) {
    if (event) event.stopPropagation();
    
    const actionsContainer = document.getElementById('pl-actions');
    const searchWrap = document.getElementById('pl-search-wrap');
    const searchInput = document.getElementById('local-playlist-search');
    
    if (!actionsContainer || !searchWrap || !searchInput) return;
    
    const isOpen = searchWrap.classList.contains('search-open');
    
    if (!isOpen) {
        // Slide open to the left
        actionsContainer.classList.add('search-open');
        searchWrap.classList.add('search-open');
        searchInput.focus();
    } else {
        // Slide closed
        actionsContainer.classList.remove('search-open');
        searchWrap.classList.remove('search-open');
        searchInput.value = ''; 
        if (typeof filterPlaylistTracks === 'function') filterPlaylistTracks(''); 
    }
};

document.addEventListener('input', (e) => {
    if (e.target.id === 'local-playlist-search') {
        filterPlaylistTracks(e.target.value.toLowerCase());
    }
});

function filterPlaylistTracks(query) {
    const trackRows = document.querySelectorAll('.playlist-track-item'); 
    trackRows.forEach(row => {
        const textContent = row.innerText.toLowerCase(); 
        if (textContent.includes(query)) {
            row.style.display = 'flex'; 
        } else {
            row.style.display = 'none';
        }
    });
}

// Initialize the model globally!
aiUserModel = loadAiUserModel();