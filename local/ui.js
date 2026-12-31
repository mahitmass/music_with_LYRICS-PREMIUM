// ==========================================
// --- UI.JS ---
// Handles: Queue drawing, marquee, context menu, visualizer,
//          immersive layout, kinetic animations, drag/drop visuals,
//          inactivity timer, view switching, track options
// Loaded BEFORE renderer.js in index.html
// ==========================================

// ==========================================
// --- TOAST NOTIFICATION ---
// ==========================================
let toastTimeout;
function showToast(msg) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.classList.remove('split-toast-active');
    toast.innerText = msg;
    toast.classList.add('show');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => toast.classList.remove('show'), 4000);
}

let activeSplitTimers = [];
function clearActiveSplitToast() {
    activeSplitTimers.forEach(id => clearTimeout(id));
    activeSplitTimers = [];
    document.querySelectorAll('.dl-split-overlay, .dl-view-ghost, .dl-particle-layer').forEach(el => el.remove());
}

function spawnDisintegrateParticles(rect, colors, count) {
    const layer = document.createElement('div');
    layer.className = 'dl-particle-layer';
    document.body.appendChild(layer);

    for (let i = 0; i < count; i++) {
        const p = document.createElement('span');
        p.className = 'dl-particle';
        const size = 2 + Math.random() * 3.5;
        const startX = rect.left + Math.random() * rect.width;
        const startY = rect.top + Math.random() * rect.height;
        const dx = 28 + Math.random() * 68;     // gentle drift right
        const dy = -(24 + Math.random() * 52);  // gentle drift up
        const rot = (Math.random() - 0.5) * 140;
        const dur = 520 + Math.random() * 380;
        const delay = Math.random() * 140;
        const color = colors[Math.floor(Math.random() * colors.length)];

        p.style.left = `${startX}px`;
        p.style.top = `${startY}px`;
        p.style.width = `${size}px`;
        p.style.height = `${size}px`;
        p.style.background = color;
        p.style.setProperty('--dx', `${dx}px`);
        p.style.setProperty('--dy', `${dy}px`);
        p.style.setProperty('--rot', `${rot}deg`);
        p.style.animationDuration = `${dur}ms`;
        p.style.animationDelay = `${delay}ms`;
        layer.appendChild(p);
    }

    const cleanupId = setTimeout(() => layer.remove(), 1200);
    activeSplitTimers.push(cleanupId);
}

function showDownloadCompleteToast(songTitle, filePath) {
    clearActiveSplitToast();
    // Hide normal toast cleanly so they don't collide
    const normalToast = document.getElementById('toast');
    if (normalToast) {
        clearTimeout(toastTimeout);
        normalToast.classList.remove('show');
    }

    const wrap = document.createElement('div');
    wrap.className = 'dl-split-overlay';

    const left = document.createElement('div');
    left.className = 'dl-split-left';
    left.innerText = `Downloaded: ${songTitle}`;

    const right = document.createElement('button');
    right.type = 'button';
    right.className = 'dl-split-right';
    right.innerHTML = `<span class="dl-view-text">View</span>`;
    const openFile = (e) => {
        if (e) e.stopPropagation();
        if (filePath) require('electron').ipcRenderer.invoke('reveal-in-folder', filePath);
    };
    right.onclick = openFile;

    wrap.appendChild(left);
    wrap.appendChild(right);
    document.body.appendChild(wrap);

    // At 4.0s (same duration as normal toast): cut left half away, keep "View" frozen in its EXACT pixel spot!
    activeSplitTimers.push(setTimeout(() => {
        if (!wrap.isConnected) return;
        const rect = right.getBoundingClientRect();

        // Spawn exact fixed-position ghost of the right ("View") half with identical bg/border/position
        const ghost = document.createElement('button');
        ghost.type = 'button';
        ghost.className = 'dl-view-ghost';
        ghost.style.left = `${rect.left}px`;
        ghost.style.top = `${rect.top}px`;
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        const textSpan = document.createElement('span');
        textSpan.className = 'dl-view-text';
        textSpan.innerText = 'View';
        ghost.appendChild(textSpan);
        ghost.onclick = openFile;
        document.body.appendChild(ghost);
        requestAnimationFrame(() => {
            if (ghost.isConnected) ghost.classList.add('pill-round');
        });

        // Remove the joined toast (left half gone, right half rounds cleanly into an oval pill in place!)
        wrap.remove();

        // +2.0s after left vanished (t = 6.0s): disintegrate BACKGROUND first toward top-right
        activeSplitTimers.push(setTimeout(() => {
            if (!ghost.isConnected) return;
            const gRect = ghost.getBoundingClientRect();
            ghost.classList.add('bg-dissolve');
            spawnDisintegrateParticles(gRect, ['rgba(76,194,255,0.85)', 'rgba(30,40,55,0.9)', 'rgba(0,0,0,0.85)', 'rgba(130,215,255,0.75)'], 28);
        }, 2000));

        // +2.6s after left vanished (t = 6.6s): disintegrate TEXT toward top-right
        activeSplitTimers.push(setTimeout(() => {
            if (!ghost.isConnected) return;
            const tRect = textSpan.getBoundingClientRect();
            textSpan.classList.add('text-dissolve');
            spawnDisintegrateParticles(tRect, ['#4cc2ff', '#ffffff', '#b5ebff'], 18);
        }, 2600));

        // +3.0s after left vanished (t = 7.0s): clean removal (particles finish fading right after)
        activeSplitTimers.push(setTimeout(() => {
            ghost.remove();
        }, 3050));
    }, 4000));
}

// ==========================================
// --- MARQUEE OBSERVER (EFFICIENT SCROLL TEXT) ---
// ==========================================
const marqueeObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        const el = entry.target;
        if (entry.isIntersecting) {
            if (el.scrollWidth > el.clientWidth + 4) el.classList.add('marquee-active');
            else el.classList.remove('marquee-active');
        } else {
            el.classList.remove('marquee-active');
        }
    });
}, { root: null, rootMargin: '50px' });

function syncMarqueeState(el) {
    if (!el) return;
    marqueeObserver.observe(el);
}

document.addEventListener('mouseover', (e) => {
    const target = e.target.closest('.q-title, .q-artist, .display-title, .display-artist');
    if (!target) return;
    if (target.scrollWidth > target.clientWidth + 2) target.classList.add('marquee-active');
});

document.addEventListener('mouseout', (e) => {
    const target = e.target.closest('.q-title, .q-artist, .display-title, .display-artist');
    if (target) target.classList.remove('marquee-active');
});

// ==========================================
// --- DRAW QUEUE ---
// ==========================================
function draw() {
    const sideSearch = document.getElementById('sidebar-search');
    const searchTerm = sideSearch ? sideSearch.value : '';

    const qList = document.getElementById('queue-list');
    const hList = document.getElementById('hover-queue-list');
    const qScroll = qList ? qList.scrollTop : 0;
    const hScroll = hList ? hList.scrollTop : 0;

    marqueeObserver.disconnect();

    const html = queue.map((s, i) => {
        let icon = s.isOnline ? "cloud" : "drag_indicator";
        return `
        <div class="item ${i === curIdx ? 'active' : ''}" data-type="queue-item" data-index="${i}" draggable="true"
             ondragstart="dragStart(event, ${i})" ondragend="dragEnd(event)"
             ondragover="dragOver(event)" ondragleave="dragLeave(event)"
             ondrop="drop(event, ${i})" onclick="play(${i})">
            <div class="item-left">
                <span class="material-icons-round drag-handle">${icon}</span>
                <div class="queue-text-wrap">
                    <div class="q-title">${i + 1}. ${typeof cleanTopicText === 'function' ? cleanTopicText(s.t) : s.t}</div>
                    <div class="q-artist">${(typeof cleanTopicText === 'function' ? cleanTopicText(s.a) : s.a) || 'Unknown Artist'}</div>
                </div>
            </div>
            <div class="del-btn" onclick="event.stopPropagation(); queue.splice(${i}, 1); if(${i} < curIdx) curIdx--; else if(${i} === curIdx && queue.length > 0) play(curIdx >= queue.length ? 0 : curIdx); draw(); saveState();">✕</div>
        </div>`;
    }).join('');

    if (qList) qList.innerHTML = html;
    if (hList) hList.innerHTML = html;
    if (qScroll > 0) qList.scrollTop = qScroll;
    if (hScroll > 0) hList.scrollTop = hScroll;

    // Initialize marquee for new elements
    if (typeof syncMarqueeState === 'function') {
        if (qList) qList.querySelectorAll('.q-title, .q-artist').forEach(syncMarqueeState);
        if (hList) hList.querySelectorAll('.q-title, .q-artist').forEach(syncMarqueeState);
    }
}

// ==========================================
// --- SCROLL TO CURRENT SONG ---
// ==========================================
function scrollToCurrentSong() {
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
}

// ==========================================
// --- VIEW SWITCHING ---
// ==========================================
function switchView(viewName) {
    const ctxMenu = document.getElementById('custom-context-menu');
    if (ctxMenu) ctxMenu.style.display = 'none';
    const panels = ['home', 'playlist', 'player', 'history'];
    panels.forEach(v => {
        const el = document.getElementById(`view-${v}`);
        if (el) {
            if (v === viewName) { el.style.display = 'flex'; el.classList.add('active'); }
            else { el.style.display = 'none'; el.classList.remove('active'); }
        }
    });
    if (viewName === 'player') document.body.classList.add('immersive');
    else document.body.classList.remove('immersive');
    document.querySelectorAll('.menu-item').forEach(el => el.classList.remove('active'));
    if (viewName === 'home') document.querySelectorAll('.menu-item')[0].classList.add('active');
    if (viewName === 'player') document.querySelectorAll('.menu-item')[1].classList.add('active');
}

function switchToPlayerView() {
    document.body.classList.remove('home-mode');
    document.body.classList.add('immersive');
    document.body.classList.add('player-mode');
    switchView('player');
    const cover = document.getElementById('album-cover');
    if (cover && cover.src) cover.style.display = 'block';
    setTimeout(() => { if (typeof scrollToCurrentSong === 'function') scrollToCurrentSong(); }, 150);
}

function switchToHomeView() {
    document.body.classList.add('home-mode');
    switchView('home');
    document.body.classList.remove('player-mode');
    document.body.classList.remove('immersive');
}

function toggleImmersive() {
    const entering = document.body.classList.toggle('immersive');
    if (entering && document.body.classList.contains('imm-layout-1')) {
        resetCyberCompactState();
        scheduleCyberCompact(7000);
    } else if (!entering) {
        resetCyberCompactState();
    }
    scrollToCurrentSong();
}

// ==========================================
// --- TRACK OPTIONS DROPDOWN ---
// ==========================================
function toggleMenu() {
    const menu = document.getElementById('track-options-dropdown');
    if (!menu) return;
    const opening = menu.style.display !== 'block';
    if (opening) {
        menu.classList.remove('sleep-open');
        updateSleepBadge();
        const dlBtn = document.getElementById('opt-download-or-reveal');
        const curS = typeof queue !== 'undefined' ? queue[curIdx] : null;
        if (dlBtn) {
            dlBtn.innerText = (curS && !curS.isOnline && curS.p) ? 'Reveal in File' : 'Download MP3';
        }
    }
    menu.style.display = opening ? 'block' : 'none';
}

// ==========================================
// --- SLEEP TIMER (TIME / SONGS / END) ---
// ==========================================
const sleepTimerState = {
    mode: null,        // null | 'time' | 'songs' | 'end'
    action: 'pause',   // 'pause' | 'close' | 'sleep' | 'shutdown'
    timeoutId: null,
    endsAt: 0,
    songsLeft: 0,      // songs allowed to start AFTER current song finishes
    draftMode: null,   // draft selection inside panel before clicking OK
    draftAction: 'pause',
    draftTime: 0,      // minutes (0.5 step)
    draftSongs: 0,     // integer songs after current
    hintShownThisOpen: false
};

function formatSleepMins(m) {
    return (Number.isInteger(m) ? m : m.toFixed(1)) + 'm';
}

function executeSleepAction() {
    const act = sleepTimerState.action || 'pause';
    const player = document.getElementById('player');
    if (player) player.pause();
    sleepTimerState.mode = null;
    sleepTimerState.timeoutId = null;
    sleepTimerState.endsAt = 0;
    sleepTimerState.songsLeft = 0;
    window.sleepCachedPaths = {};
    require('electron').ipcRenderer.invoke('clear-sleep-cache').catch(() => {});
    updateSleepBadge();

    if (act === 'close') {
        if (typeof showToast === 'function') showToast('😴 Sleep timer — closing app...');
        require('electron').ipcRenderer.invoke('sleep-timer-action', 'close');
    } else if (act === 'sleep') {
        if (typeof showToast === 'function') showToast('😴 Sleep timer — putting PC to sleep...');
        require('electron').ipcRenderer.invoke('sleep-timer-action', 'sleep');
    } else if (act === 'shutdown') {
        if (typeof showToast === 'function') showToast('😴 Shutting down in 15s (run shutdown /a to cancel)');
        require('electron').ipcRenderer.invoke('sleep-timer-action', 'shutdown');
    } else {
        if (typeof showToast === 'function') showToast('😴 Sleep timer ended — playback paused.');
    }
}

function updateSleepBadge() {
    const badge = document.getElementById('sleep-timer-badge');
    const clearBtn = document.getElementById('sleep-clear-btn');
    if (!badge) return;
    if (sleepTimerState.mode === 'time' && sleepTimerState.endsAt > Date.now()) {
        const minsLeft = Math.max(0.5, Math.ceil((sleepTimerState.endsAt - Date.now()) / 30000) / 2);
        badge.innerText = formatSleepMins(minsLeft);
        badge.style.display = 'inline-block';
        if (clearBtn) clearBtn.style.display = 'inline-block';
    } else if (sleepTimerState.mode === 'songs') {
        badge.innerText = `${sleepTimerState.songsLeft}s`;
        badge.style.display = 'inline-block';
        if (clearBtn) clearBtn.style.display = 'inline-block';
    } else if (sleepTimerState.mode === 'end') {
        badge.innerText = 'End';
        badge.style.display = 'inline-block';
        if (clearBtn) clearBtn.style.display = 'inline-block';
    } else {
        badge.style.display = 'none';
        if (clearBtn) clearBtn.style.display = 'none';
    }
}

function renderSleepDraftUI() {
    const timeVal = document.getElementById('sleep-time-val');
    const songsVal = document.getElementById('sleep-songs-val');
    const timeWrap = document.getElementById('sleep-time-stepper');
    const songsWrap = document.getElementById('sleep-songs-stepper');
    const endBtn = document.getElementById('sleep-end-btn');
    const actionWrap = document.getElementById('sleep-action-wrap');
    const hintEl = document.getElementById('sleep-action-hint');

    if (timeVal) timeVal.innerText = sleepTimerState.draftTime > 0 ? formatSleepMins(sleepTimerState.draftTime) : '0m';
    if (songsVal) songsVal.innerText = String(sleepTimerState.draftSongs);
    if (timeWrap) timeWrap.classList.toggle('selected', sleepTimerState.draftMode === 'time' && sleepTimerState.draftTime > 0);
    if (songsWrap) songsWrap.classList.toggle('selected', sleepTimerState.draftMode === 'songs' && sleepTimerState.draftSongs > 0);
    if (endBtn) endBtn.classList.toggle('selected', sleepTimerState.draftMode === 'end');

    const hasSelection = Boolean(sleepTimerState.draftMode);
    if (actionWrap) {
        actionWrap.classList.toggle('visible', hasSelection);
        document.querySelectorAll('.sleep-action-chip').forEach(btn => {
            btn.classList.toggle('selected', btn.getAttribute('data-action') === sleepTimerState.draftAction);
        });
    }

    // Show hint bubble whenever a timer/end option is selected
    if (hintEl) {
        hintEl.classList.toggle('show-hint', hasSelection);
    }

    updateSleepBadge();
}

window.selectSleepAction = function (action, e) {
    if (e) e.stopPropagation();
    sleepTimerState.draftAction = action;
    renderSleepDraftUI();
};

window.openSleepTimerPanel = function (e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('track-options-dropdown');
    if (!menu) return;
    sleepTimerState.draftMode = sleepTimerState.mode;
    sleepTimerState.draftAction = sleepTimerState.action || 'pause';
    sleepTimerState.hintShownThisOpen = false;
    sleepTimerState.draftTime = sleepTimerState.mode === 'time' && sleepTimerState.endsAt > Date.now()
        ? Math.max(0.5, Math.round(((sleepTimerState.endsAt - Date.now()) / 60000) * 2) / 2)
        : 0;
    sleepTimerState.draftSongs = sleepTimerState.mode === 'songs' ? sleepTimerState.songsLeft : 0;
    renderSleepDraftUI();
    menu.classList.add('sleep-open');
};

window.closeSleepTimerPanel = function (e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('track-options-dropdown');
    if (menu) menu.classList.remove('sleep-open');
};

window.stepSleepTime = function (delta, e) {
    if (e) e.stopPropagation();
    let next = Math.max(0, Math.round((sleepTimerState.draftTime + delta) * 2) / 2);
    sleepTimerState.draftTime = next;
    if (next > 0) {
        sleepTimerState.draftMode = 'time';
        sleepTimerState.draftSongs = 0;
    } else if (sleepTimerState.draftMode === 'time') {
        sleepTimerState.draftMode = null;
    }
    renderSleepDraftUI();
};

window.stepSleepSongs = function (delta, e) {
    if (e) e.stopPropagation();
    let next = Math.max(0, Math.round(sleepTimerState.draftSongs + delta));
    sleepTimerState.draftSongs = next;
    if (next > 0) {
        sleepTimerState.draftMode = 'songs';
        sleepTimerState.draftTime = 0;
    } else if (sleepTimerState.draftMode === 'songs') {
        sleepTimerState.draftMode = null;
    }
    renderSleepDraftUI();
};

window.toggleSleepEndOption = function (e) {
    if (e) e.stopPropagation();
    if (sleepTimerState.draftMode === 'end') {
        sleepTimerState.draftMode = null;
    } else {
        sleepTimerState.draftMode = 'end';
        sleepTimerState.draftTime = 0;
        sleepTimerState.draftSongs = 0;
    }
    renderSleepDraftUI();
};

function getSleepTimerCacheTargets() {
    if (typeof queue === 'undefined' || !Array.isArray(queue) || queue.length === 0) return [];
    const curSong = queue[curIdx];
    const audioEl = document.getElementById('player');
    const targets = [];

    const pushIfOnline = (s) => {
        if (!s || !s.isOnline) return;
        const key = s.ytId || `${(s.t || '').trim().toLowerCase()}::${(s.a || '').trim().toLowerCase()}`;
        if (!s.ytId && (!s.p || !s.p.startsWith('http'))) return;
        if (!targets.some(t => t.key === key)) {
            targets.push({ key, ytId: s.ytId || null, url: s.p || null });
        }
    };

    // Always include current song so it finishes even if Wi-Fi drops mid-song
    pushIfOnline(curSong);

    if (sleepTimerState.mode === 'songs' && sleepTimerState.songsLeft > 0) {
        const maxExtra = Math.min(sleepTimerState.songsLeft, 10);
        for (let offset = 1; offset <= maxExtra && curIdx + offset < queue.length; offset++) {
            pushIfOnline(queue[curIdx + offset]);
        }
    } else if (sleepTimerState.mode === 'time' && sleepTimerState.endsAt > Date.now()) {
        const totalSec = (sleepTimerState.endsAt - Date.now()) / 1000;
        const curRemaining = audioEl && audioEl.duration && isFinite(audioEl.duration)
            ? Math.max(0, audioEl.duration - (audioEl.currentTime || 0))
            : 210;
        let budget = totalSec - curRemaining;
        let offset = 1;
        while (budget > 0 && offset <= 8 && curIdx + offset < queue.length) {
            const nextSong = queue[curIdx + offset];
            pushIfOnline(nextSong);
            const estDur = (nextSong && nextSong.duration > 30) ? nextSong.duration : 210;
            budget -= estDur;
            offset++;
        }
    }
    return targets;
}

function triggerSleepTimerPrecache(baseToast) {
    const targets = getSleepTimerCacheTargets();
    if (targets.length === 0) {
        if (typeof showToast === 'function') showToast(baseToast);
        return;
    }
    if (typeof showToast === 'function') showToast(`${baseToast} (caching ${targets.length} offline...)`);
    require('electron').ipcRenderer.invoke('precache-sleep-songs', targets).then(res => {
        if (res && res.map) {
            window.sleepCachedPaths = Object.assign({}, window.sleepCachedPaths || {}, res.map);
        }
        if (res && res.total > 0 && typeof showToast === 'function') {
            if (res.cached === res.total) {
                showToast(`✅ ${res.cached} track${res.cached === 1 ? '' : 's'} cached offline for Sleep Timer!`);
            } else if (res.cached > 0) {
                showToast(`⚠ Cached ${res.cached}/${res.total} tracks offline.`);
            }
        }
    }).catch(() => {});
}

window.clearSleepTimer = function (e) {
    if (e) e.stopPropagation();
    if (sleepTimerState.timeoutId) clearTimeout(sleepTimerState.timeoutId);
    sleepTimerState.timeoutId = null;
    sleepTimerState.mode = null;
    sleepTimerState.action = 'pause';
    sleepTimerState.endsAt = 0;
    sleepTimerState.songsLeft = 0;
    sleepTimerState.draftMode = null;
    sleepTimerState.draftAction = 'pause';
    sleepTimerState.draftTime = 0;
    sleepTimerState.draftSongs = 0;
    window.sleepCachedPaths = {};
    require('electron').ipcRenderer.invoke('clear-sleep-cache').catch(() => {});
    renderSleepDraftUI();
    if (typeof showToast === 'function') showToast('Sleep timer turned off.');
    const menu = document.getElementById('track-options-dropdown');
    if (menu) { menu.classList.remove('sleep-open'); menu.style.display = 'none'; }
};

window.confirmSleepTimer = function (e) {
    if (e) e.stopPropagation();
    if (sleepTimerState.timeoutId) clearTimeout(sleepTimerState.timeoutId);
    sleepTimerState.timeoutId = null;
    sleepTimerState.endsAt = 0;
    sleepTimerState.songsLeft = 0;
    sleepTimerState.action = sleepTimerState.draftAction || 'pause';

    const actLabel = { pause: 'pause', close: 'close app', sleep: 'sleep PC', shutdown: 'shutdown PC' }[sleepTimerState.action] || 'pause';

    if (sleepTimerState.draftMode === 'time' && sleepTimerState.draftTime > 0) {
        const mins = sleepTimerState.draftTime;
        sleepTimerState.mode = 'time';
        sleepTimerState.endsAt = Date.now() + mins * 60000;
        sleepTimerState.timeoutId = setTimeout(executeSleepAction, mins * 60000);
        triggerSleepTimerPrecache(`😴 Timer: ${formatSleepMins(mins)} → ${actLabel}`);
    } else if (sleepTimerState.draftMode === 'songs' && sleepTimerState.draftSongs > 0) {
        sleepTimerState.mode = 'songs';
        sleepTimerState.songsLeft = sleepTimerState.draftSongs;
        triggerSleepTimerPrecache(`😴 After current + ${sleepTimerState.songsLeft} song${sleepTimerState.songsLeft === 1 ? '' : 's'} → ${actLabel}`);
    } else if (sleepTimerState.draftMode === 'end') {
        sleepTimerState.mode = 'end';
        triggerSleepTimerPrecache(`😴 End of song → ${actLabel}`);
    } else {
        sleepTimerState.mode = null;
        sleepTimerState.action = 'pause';
        window.sleepCachedPaths = {};
        require('electron').ipcRenderer.invoke('clear-sleep-cache').catch(() => {});
        if (typeof showToast === 'function') showToast('Sleep timer off.');
    }

    updateSleepBadge();
    const menu = document.getElementById('track-options-dropdown');
    if (menu) { menu.classList.remove('sleep-open'); menu.style.display = 'none'; }
};

window.handleSleepTimerOnSongEnd = function () {
    if (sleepTimerState.mode === 'end') {
        executeSleepAction();
        return true;
    }
    if (sleepTimerState.mode === 'songs') {
        if (sleepTimerState.songsLeft > 0) {
            sleepTimerState.songsLeft--;
            updateSleepBadge();
            return false; // allow next song to play
        }
        executeSleepAction();
        return true;
    }
    return false;
};

function toggleClearMenu() {
    const menu = document.getElementById('clear-menu');
    if (!menu) return;
    menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
}

function shareTrack() {
    const song = queue[curIdx];
    if (!song) return;
    navigator.clipboard.writeText(`Listening to ${song.t} by ${song.a} on Pro Media Player!`);
    showToast("Share text copied to clipboard!");
    toggleMenu();
}

function downloadTrack() {
    const s = queue[curIdx];
    if (!s) return;
    if (!s.isOnline && s.p) {
        require('electron').ipcRenderer.invoke('reveal-in-folder', s.p).then(ok => {
            if (!ok && typeof showToast === 'function') showToast('File not found on disk.');
        });
        toggleMenu();
        return;
    }
    showToast(`Preparing download for: ${s.t}...`);
    require('electron').ipcRenderer.invoke('download-song-with-metadata', {
        title: s.t,
        artist: s.a,
        url: s.p,
        cover: s.cover
    }).then(result => {
        if (result && result.success) {
            if (typeof showDownloadCompleteToast === 'function') showDownloadCompleteToast(s.t, result.filePath);
            else showToast(`Downloaded: ${s.t}`);
        } else if (result && result.error !== 'Cancelled') {
            showToast(`Metadata download failed. Opening raw stream...`);
            require('electron').shell.openExternal(s.p);
        }
    }).catch(err => {
        showToast(`Metadata download failed. Opening raw stream...`);
        require('electron').shell.openExternal(s.p);
    });
    toggleMenu();
}

function saveToPlaylist() {
    const song = queue[curIdx];
    if (!song) return;
    let localPl = JSON.parse(localStorage.getItem('myLocalPlaylist') || '[]');
    const existingIdx = localPl.findIndex(s => s.t === song.t && s.a === song.a);
    if (existingIdx !== -1) {
        localPl.splice(existingIdx, 1);
        if (typeof showToast === 'function') showToast("🗑️ Removed from Local Playlist!");
    } else {
        localPl.push(song);
        if (typeof showToast === 'function') showToast("❤️ Saved to Local Playlist!");
    }
    localStorage.setItem('myLocalPlaylist', JSON.stringify(localPl));
    if (typeof toggleMenu === 'function') toggleMenu();
}

function goToArtist() {
    const song = queue[curIdx];
    if (!song) return;
    switchToHomeView();
    const immSearch = document.getElementById('imm-search');
    immSearch.value = song.a;
    immSearch.focus();
    filterQueue(song.a, 'imm-search-results', true);
    toggleMenu();
}

// ==========================================
// --- ALBUM ART ---
// ==========================================
function fallbackArt(title) {
    let hash = 0;
    for (let i = 0; i < title.length; i++) hash = title.charCodeAt(i) + ((hash << 5) - hash);
    const c1 = `hsl(${hash % 360}, 70%, 50%)`, c2 = `hsl(${(hash + 40) % 360}, 80%, 30%)`;
    const cover = document.getElementById('album-cover');
    cover.style.display = "none";
    cover.removeAttribute('src');
    document.getElementById('bg-blur').style.backgroundImage = `linear-gradient(45deg, ${c1}, ${c2})`;
}

function extractAlbumArt(song) {
    const coverImg = document.getElementById('album-cover');
    const bgBlur = document.getElementById('bg-blur');
    fetch(encodeURI(`file://${song.p.replace(/\\/g, '/')}`).replace(/#/g, '%23').replace(/\?/g, '%3F'))
        .then(res => res.blob()).then(blob => {
            window.jsmediatags.read(blob, {
                onSuccess: function (tag) {
                    const picture = tag.tags.picture;
                    if (picture) {
                        let b64 = "";
                        const bytes = new Uint8Array(picture.data);
                        for (let i = 0; i < bytes.byteLength; i++) b64 += String.fromCharCode(bytes[i]);
                        const b = "data:" + picture.format + ";base64," + window.btoa(b64);
                        song.cover = b;
                        coverImg.src = b; coverImg.style.display = "block";
                        bgBlur.style.backgroundImage = `url(${b})`;
                        if ('mediaSession' in navigator) {
                            navigator.mediaSession.metadata = new MediaMetadata({
                                title: song.t,
                                artist: song.a,
                                artwork: [{ src: b, sizes: '512x512', type: picture.format || 'image/jpeg' }]
                            });
                        }

                    } else fallbackArt(song.t);
                },
                onError: () => fallbackArt(song.t)
            });
        }).catch(() => fallbackArt(song.t));
}

// ==========================================
// --- INACTIVITY TIMER ---
// ==========================================
let inactivityTimer;

function resetInactivityTimer() {
    const pBar = document.querySelector('.player-bar');
    if (!pBar) return;
    if (pBar.classList.contains('idle')) pBar.classList.remove('idle');
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => { pBar.classList.add('idle'); }, 300000);
}

window.addEventListener('mousemove', resetInactivityTimer);
window.addEventListener('mousedown', resetInactivityTimer);
window.addEventListener('keydown', resetInactivityTimer);
window.addEventListener('focus', resetInactivityTimer);

// ==========================================
// --- UNIFIED RIGHT-CLICK CONTEXT MENU ---
// ==========================================
window.ctxTargetSong = null;

document.addEventListener('contextmenu', (e) => {
    window.ctxMouseX = e.clientX;
    window.ctxMouseY = e.clientY;

    const card = e.target.closest('.song-card[data-type="song"]');
    const searchItem = e.target.closest('.item[data-type="search-result"]');
    const playlistCard = e.target.closest('.song-card[data-type="playlist"]');
    const queueItem = e.target.closest('.item[data-type="queue-item"]');
    const globalHistoryItem = e.target.closest('[data-type="history-item"], [data-type="history-search-result"], [data-type="local-search-result"]');

    // 🔥 NEW: Detect clicks on your imported Library Playlists
    const sidebarPlaylist = e.target.closest('.playlist-link');

    const menu = document.getElementById('custom-context-menu');
    if (!menu) return;

    let menuHtml = '';

    if (card || searchItem) {
        e.preventDefault();
        const el = card || searchItem;

        // 🔥 THE FIX: Check if the element has a bundled 'data-song' JSON object first!
        const encodedData = el.getAttribute('data-song');
        if (encodedData) {
            window.ctxTargetSong = JSON.parse(decodeURIComponent(encodedData));
        } else {
            // Fallback for homepage cards that use individual data attributes
            window.ctxTargetSong = {
                t: el.getAttribute('data-title') || 'Unknown Track',
                a: el.getAttribute('data-artist') || 'Unknown Artist',
                cover: el.getAttribute('data-cover') || '',
                p: el.getAttribute('data-url') || '',
                ytId: el.getAttribute('data-ytid') || '',
                isOnline: true,
                needsAudioStream: !el.getAttribute('data-url')
            };
        }

        menuHtml = `
            <div class="context-item" onclick="playNextDirect(window.ctxTargetSong)"><span class="material-icons-round">queue_play_next</span> Play Next</div>
            <div class="context-item" onclick="addToQueueDirect(window.ctxTargetSong)"><span class="material-icons-round">playlist_add</span> Add to Bottom</div>
            <div class="context-item" onclick="openPlaylistPicker(window.ctxTargetSong)"><span class="material-icons-round">favorite</span> Save to Local Favorites</div>
        `;
    } else if (playlistCard) {
        e.preventDefault();
        const plId = playlistCard.getAttribute('data-id');
        const plTitle = playlistCard.getAttribute('data-title');
        menuHtml = `
            <div class="context-item" onclick="loadSaavnPlaylist('${plId}', '${plTitle}')"><span class="material-icons-round">play_circle</span> Load Entire Playlist</div>
        `;
    } else if (queueItem) {
        e.preventDefault();
        const qIdx = parseInt(queueItem.getAttribute('data-index'));
        const song = queue[qIdx];
        if (!song) return;
        window.ctxTargetSong = song;

        // 🔥 THE FIX: Removed 'Play Now', Added 'Play Next' and 'Add to Bottom' for queue items!
        menuHtml = `
            <div class="context-item" onclick="playNextDirect(window.ctxTargetSong)"><span class="material-icons-round">queue_play_next</span> Play Next</div>
            <div class="context-item" onclick="addToQueueDirect(window.ctxTargetSong)"><span class="material-icons-round">playlist_add</span> Add to Bottom</div>
            <div class="context-item" onclick="removeFromQueue(${qIdx})"><span class="material-icons-round">remove_circle_outline</span> Remove from Queue</div>
            <div class="context-item" onclick="openPlaylistPicker(window.ctxTargetSong)"><span class="material-icons-round">favorite</span> Save to Local Favorites</div>
            <div class="context-item" onclick="shareTrackDirect(window.ctxTargetSong)"><span class="material-icons-round">share</span> Share Link</div>
        `;
    } else if (globalHistoryItem) {
        e.preventDefault();
        const songData = globalHistoryItem.getAttribute('data-song');
        if (!songData) return;
        let parsedSong = JSON.parse(decodeURIComponent(songData));
        const isFromHistory = globalHistoryItem.getAttribute('data-is-history') === 'true'
            || globalHistoryItem.getAttribute('data-type') === 'history-search-result';
        if (isFromHistory && typeof sanitizeHistorySong === 'function') {
            parsedSong = sanitizeHistorySong(parsedSong);
        }
        window.ctxTargetSong = parsedSong;
        const favIdx = globalHistoryItem.getAttribute('data-local-fav-idx');
        const favAction = favIdx !== null
            ? `<div class="context-item" onclick="removeFromLocalFavorites(${parseInt(favIdx, 10)})"><span class="material-icons-round">delete_outline</span> Remove from Local Favorites</div>`
            : `<div class="context-item" onclick="openPlaylistPicker(window.ctxTargetSong)"><span class="material-icons-round">favorite</span> Save to Local Favorites</div>`;
        menuHtml = `
            <div class="context-item" onclick="playNextDirect(window.ctxTargetSong)"><span class="material-icons-round">queue_play_next</span> Play Next</div>
            <div class="context-item" onclick="addToQueueDirect(window.ctxTargetSong)"><span class="material-icons-round">playlist_add</span> Add to Bottom</div>
            ${favAction}
            <div class="context-item" onclick="shareTrackDirect(window.ctxTargetSong)"><span class="material-icons-round">share</span> Share Link</div>
        `;
    } else {
        return;
    }

    menu.innerHTML = menuHtml;
    const menuHeight = 180;
    let yPos = e.pageY;
    if (yPos + menuHeight > window.innerHeight) yPos = window.innerHeight - menuHeight;
    menu.style.left = `${e.pageX}px`;
    menu.style.top = `${yPos}px`;
    menu.style.display = 'block';

    // 🔥 1. The smart check goes HERE, inside the right-click event
    if (e.target.closest('#hover-q') || e.target.closest('.hover-queue-hitbox')) {
        document.body.classList.add('lock-hover-queue');
    }
}); // <-- End of the right-click listener

document.addEventListener('click', (e) => {
    const menu = document.getElementById('custom-context-menu');
    if (menu && !e.target.closest('#custom-context-menu')) menu.style.display = 'none';

    // 🔥 2. This MUST be 'remove', so the queue unlocks when you click away!
    document.body.classList.remove('lock-hover-queue');
});

document.addEventListener('click', (e) => {
    const clearMenu = document.getElementById('clear-menu');
    if (clearMenu && !e.target.closest('.clear-dropdown-wrap')) clearMenu.style.display = 'none';
    const dots = document.getElementById('options-trigger');
    const menu = document.getElementById('track-options-dropdown');
    if (menu && e.target !== dots && !menu.contains(e.target)) menu.style.display = 'none';
});

// ==========================================
// --- KINETIC ANIMATION (WHOOSH) ---
// ==========================================
function animateWhoosh(song, startX, startY, type) {
    const ghost = document.createElement('div');
    ghost.className = 'flying-card';

    // 🔥 THE FIX: Safely fallback to 'Unknown Track' if the search result didn't provide a title
    const titleText = song.t || 'Unknown Track';
    const safeT = titleText.replace(/'/g, "\\'").replace(/"/g, '&quot;');

    const coverHtml = song.cover
        ? `<img src="${song.cover}" style="width:36px; height:36px; border-radius:4px; object-fit:cover;">`
        : `<div style="width:36px; height:36px; background:#333; border-radius:4px; display:flex; align-items:center; justify-content:center;"><span class="material-icons-round" style="font-size:20px;">music_note</span></div>`;

    ghost.innerHTML = `${coverHtml}<div style="font-size:0.9rem; font-weight:bold; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:180px;">${safeT}</div>`;
    document.body.appendChild(ghost);

    ghost.style.left = startX + 'px';
    ghost.style.top = startY + 'px';
    ghost.style.transform = 'scale(1)';
    void ghost.offsetWidth;

    const sidebar = document.querySelector('.yt-sidebar');
    let targetX = 130, targetY = window.innerHeight / 2;
    if (sidebar) {
        const rect = sidebar.getBoundingClientRect();
        targetX = rect.left + (rect.width / 2) - 50;
        targetY = type === 'next' ? rect.top + 150 : rect.bottom - 100;
    }

    ghost.style.transform = `translate(${targetX - startX}px, ${targetY - startY}px) scale(0.15) rotate(-15deg)`;
    ghost.style.opacity = '0';
    setTimeout(() => ghost.remove(), 600);
}

// ==========================================
// --- CONTEXT MENU ACTION HELPERS ---
// ==========================================
function closeSearchDropdowns() {
    const s1 = document.getElementById('sidebar-search-results');
    const s2 = document.getElementById('imm-search-results');
    if (s1) s1.style.display = 'none';
    if (s2) s2.style.display = 'none';
}

function findSongIndexInQueue(song) {
    if (!song || !Array.isArray(queue)) return -1;
    const norm = (str) => (typeof cleanTopicText === 'function' ? cleanTopicText(str || '') : (str || '')).trim().toLowerCase();
    const targetTitle = norm(song.t);
    const targetArtist = norm(song.a);
    return queue.findIndex(q => {
        if (!q) return false;
        if (song.ytId && q.ytId && song.ytId === q.ytId) return true;
        if (!song.isOnline && !q.isOnline && song.p && q.p && song.p === q.p) return true;
        if (targetTitle && norm(q.t) === targetTitle && norm(q.a) === targetArtist) return true;
        return false;
    });
}

function playNextDirect(song) {
    const existingIdx = findSongIndexInQueue(song);
    if (existingIdx !== -1) {
        if (existingIdx === curIdx) {
            if (typeof showToast === 'function') showToast(`"${song.t}" is already playing!`);
        } else if (existingIdx === curIdx + 1) {
            if (typeof showToast === 'function') showToast(`"${song.t}" is already playing next!`);
        } else {
            const [moved] = queue.splice(existingIdx, 1);
            if (existingIdx < curIdx) curIdx--;
            queue.splice(curIdx + 1, 0, moved);
            animateWhoosh(song, window.ctxMouseX, window.ctxMouseY, 'next');
            if (typeof draw === 'function') draw();
            if (typeof saveState === 'function') saveState();
            if (typeof showToast === 'function') showToast(`Moved "${song.t}" to Play Next!`);
        }
        document.getElementById('custom-context-menu').style.display = 'none';
        closeSearchDropdowns();
        return;
    }

    animateWhoosh(song, window.ctxMouseX, window.ctxMouseY, 'next');
    if (queue.length === 0) queue.push(song);
    else queue.splice(curIdx + 1, 0, song);
    if (typeof draw === 'function') draw();
    if (typeof saveState === 'function') saveState();
    if (typeof showToast === 'function') showToast(`"${song.t}" will play next!`);
    document.getElementById('custom-context-menu').style.display = 'none';
    closeSearchDropdowns();
}

function addToQueueDirect(song) {
    animateWhoosh(song, window.ctxMouseX, window.ctxMouseY, 'bottom');
    queue.push(song);
    if (typeof draw === 'function') draw();
    if (typeof saveState === 'function') saveState();
    if (typeof showToast === 'function') showToast(`"${song.t}" added to bottom of queue`);
    document.getElementById('custom-context-menu').style.display = 'none';
    closeSearchDropdowns();
}

function openPlaylistPicker(song) {
    let localPl = JSON.parse(localStorage.getItem('myLocalPlaylist') || '[]');
    if (!localPl.some(s => s.t === song.t)) {
        localPl.push(song);
        localStorage.setItem('myLocalPlaylist', JSON.stringify(localPl));
        if (typeof showToast === 'function') showToast("Added to Local Favorites! ❤️");
    } else {
        if (typeof showToast === 'function') showToast("Already in favorites!");
    }
    document.getElementById('custom-context-menu').style.display = 'none';
    closeSearchDropdowns();
}

function removeFromQueue(index) {
    queue.splice(index, 1);
    if (index < curIdx) curIdx--;
    else if (index === curIdx && queue.length > 0) play(curIdx >= queue.length ? 0 : curIdx);
    if (typeof draw === 'function') draw();
    if (typeof saveState === 'function') saveState();
    document.getElementById('custom-context-menu').style.display = 'none';
    closeSearchDropdowns();
}

function shareTrackDirect(song) {
    navigator.clipboard.writeText(`Listening to ${song.t} by ${song.a} on Pro Media Player!`);
    if (typeof showToast === 'function') showToast("Share text copied!");
    document.getElementById('custom-context-menu').style.display = 'none';
    closeSearchDropdowns();
}

// ==========================================
// --- IMMERSIVE LAYOUT ENGINE ---
// ==========================================
let currentImmMode = 0;
let cyberCompactTimer = null;
let isHoveringAlbumCover = false;

function hasActiveLyricsToDisplay() {
    if (typeof lyricsEnabled !== 'undefined' && !lyricsEnabled) return false;
    const s = (typeof queue !== 'undefined' && typeof curIdx !== 'undefined') ? queue[curIdx] : null;
    if (s && typeof getLyricTrackId === 'function' && localStorage.getItem('noLyr_' + getLyricTrackId(s))) return false;
    const lContentEl = document.getElementById('l-content');
    if (!lContentEl) return false;
    if (typeof lyrics !== 'undefined' && lyrics.length > 0) return true;
    const lineCount = lContentEl.querySelectorAll('.lyric-line').length;
    if (lineCount > 1) return true;
    if (lineCount === 0) return false;
    const singleText = (lContentEl.innerText || '').trim();
    if (!singleText) return false;
    if (/^(no lyrics found|lyrics (are )?disabled|lyrics permanently disabled|waking up lyrics|searching|api error|app error)/i.test(singleText)) {
        return false;
    }
    return true;
}

function resetCyberCompactState() {
    if (cyberCompactTimer) {
        clearTimeout(cyberCompactTimer);
        cyberCompactTimer = null;
    }
    document.body.classList.remove('cyber-compact');
}

function syncCyberCompactForLyrics(delayMs = 7000) {
    if (!document.body.classList.contains('imm-layout-1')) return;
    if (!hasActiveLyricsToDisplay()) {
        resetCyberCompactState();
        return;
    }
    if (!document.body.classList.contains('cyber-compact') && !cyberCompactTimer && !isHoveringAlbumCover) {
        scheduleCyberCompact(delayMs);
    }
}

function scheduleCyberCompact(delayMs) {
    if (cyberCompactTimer) {
        clearTimeout(cyberCompactTimer);
        cyberCompactTimer = null;
    }
    if (!document.body.classList.contains('imm-layout-1') || !hasActiveLyricsToDisplay()) {
        document.body.classList.remove('cyber-compact');
        return;
    }
    cyberCompactTimer = setTimeout(() => {
        cyberCompactTimer = null;
        if (document.body.classList.contains('imm-layout-1') && !isHoveringAlbumCover && hasActiveLyricsToDisplay()) {
            document.body.classList.add('cyber-compact');
        } else {
            document.body.classList.remove('cyber-compact');
        }
    }, delayMs);
}

window.addEventListener('load', () => {
    const albumCoverEl = document.getElementById('album-cover');
    if (albumCoverEl) {
        albumCoverEl.style.cursor = 'pointer';
        albumCoverEl.title = 'Click to change layout mode';
        albumCoverEl.addEventListener('mouseenter', () => {
            isHoveringAlbumCover = true;
            if (!document.body.classList.contains('imm-layout-1')) return;
            if (cyberCompactTimer) {
                clearTimeout(cyberCompactTimer);
                cyberCompactTimer = null;
            }
            document.body.classList.remove('cyber-compact');
        });
        albumCoverEl.addEventListener('mouseleave', () => {
            isHoveringAlbumCover = false;
            if (!document.body.classList.contains('imm-layout-1')) return;
            scheduleCyberCompact(10000);
        });
        albumCoverEl.addEventListener('click', (e) => {
            if (!document.body.classList.contains('immersive')) return;
            e.stopPropagation();
            currentImmMode = (currentImmMode + 1) % 3;
            document.body.classList.remove('imm-layout-1', 'imm-layout-2');
            resetCyberCompactState();
            if (currentImmMode === 1) {
                document.body.classList.add('imm-layout-1');
                showToast("🟢 Mode: Cyberpunk Studio");
                isDrawingWaveform = false;
                initRealVisualizer();
                scheduleCyberCompact(7000);
            } else if (currentImmMode === 2) {
                document.body.classList.add('imm-layout-2');
                showToast("🎨 Mode: Zen Artistic Canvas");
            } else {
                showToast("📺 Mode: Classic UI");
            }
            setTimeout(() => { if (typeof scrollToCurrentSong === 'function') scrollToCurrentSong(); }, 500);
        });
    }

    // Double-click to cycle modes
    const playerView = document.getElementById('view-player');
    if (playerView) {
        playerView.removeAttribute('title');
        playerView.addEventListener('mousedown', (e) => { if (e.detail > 1) e.preventDefault(); });
        playerView.addEventListener('dblclick', (e) => {
            if (!document.body.classList.contains('immersive')) return;
            if (e.target.closest('.lyric-line') || e.target.closest('.lyric-tools') || e.target.closest('.yt-player-bar')) return;
            window.getSelection().removeAllRanges();
            currentImmMode = (currentImmMode + 1) % 3;
            document.body.classList.remove('imm-layout-1', 'imm-layout-2');
            resetCyberCompactState();
            const pBar = document.querySelector('.yt-player-bar');
            if (pBar) { pBar.style.transform = ''; pBar.style.opacity = ''; pBar.style.pointerEvents = ''; }
            if (currentImmMode === 1) {
                document.body.classList.add('imm-layout-1');
                if (typeof showToast === 'function') showToast("🟢 Mode: Cyberpunk Studio");
                isDrawingWaveform = false;
                initRealVisualizer();
                scheduleCyberCompact(7000);
            } else if (currentImmMode === 2) {
                document.body.classList.add('imm-layout-2');
                if (typeof showToast === 'function') showToast("🎨 Mode: Zen Artistic Canvas");
            } else {
                if (typeof showToast === 'function') showToast("📺 Mode: Classic UI");
                if (typeof resetInactivityTimer === 'function') resetInactivityTimer();
            }
            setTimeout(() => { if (typeof scrollToCurrentSong === 'function') scrollToCurrentSong(); }, 500);
        });
    }

    // Click-and-hold to toggle immersive
    const lViewEl = document.getElementById('l-view');
    if (lViewEl) {
        let grabTimer;
        window.isGrabbing = false;
        lViewEl.addEventListener('mousedown', (e) => {
            if (isEditing) return;
            if (e.offsetX >= lViewEl.clientWidth - 15) return;
            window.isGrabbing = false;
            grabTimer = setTimeout(() => {
                window.isGrabbing = true;
                toggleImmersive();
            }, 400);
        });
        lViewEl.addEventListener('mouseup', () => clearTimeout(grabTimer));
        lViewEl.addEventListener('mouseleave', () => clearTimeout(grabTimer));
    }

    // Pause/play body class for visualizer
    const globalAudioEl = document.querySelector('audio') || window.audio;
    if (globalAudioEl) {
        globalAudioEl.addEventListener('pause', () => document.body.classList.add('is-paused'));
        globalAudioEl.addEventListener('play', () => document.body.classList.remove('is-paused'));
    }

    // Start inactivity timer
    resetInactivityTimer();
});

// ==========================================
// --- REAL-TIME CANVAS VISUALIZER ---
// ==========================================
let audioCtx, analyser, mediaSource;
let visDataArray;
let canvasLeft, ctxLeft, canvasRight, ctxRight;
let isDrawingWaveform = false;
let activeVisColor = 'rgba(255, 255, 255,';
let activeVisOutline = 'rgba(255, 255, 255,';
let isDarkVisColor = false;

// Extract dominant color from album art
window.addEventListener('load', () => {
    const albumImgEl = document.getElementById('album-cover');
    if (albumImgEl) {
        albumImgEl.addEventListener('load', function () {
            const visWrap = document.getElementById('cyber-visualizer');
            try {
                let c = document.createElement('canvas');
                c.width = 1; c.height = 1;
                let ctx = c.getContext('2d');
                ctx.drawImage(this, 0, 0, 1, 1);
                let [r0, g0, b0] = ctx.getImageData(0, 0, 1, 1).data;
                let r = Math.min(255, r0 + 50), g = Math.min(255, g0 + 50), b = Math.min(255, b0 + 50);
                activeVisColor = `rgba(${r}, ${g}, ${b},`;

                // ONLY for neutral near-black / dark-grey covers (like Goosebumps), not colored covers (like Asphalt 9 blue)
                const rawLuma = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
                const rawMax = Math.max(r0, g0, b0);
                const rawChroma = rawMax - Math.min(r0, g0, b0);
                isDarkVisColor = (rawMax < 26) || (rawChroma < 20 && rawLuma < 75);
                if (isDarkVisColor) {
                    const or = Math.min(255, r + 125), og = Math.min(255, g + 125), ob = Math.min(255, b + 125);
                    activeVisOutline = `rgba(${or}, ${og}, ${ob},`;
                } else {
                    activeVisOutline = activeVisColor;
                }
            } catch (e) {
                activeVisColor = 'rgba(255, 255, 255,';
                activeVisOutline = activeVisColor;
                isDarkVisColor = false;
            }
            if (visWrap) visWrap.classList.toggle('dark-vis-fix', isDarkVisColor);
        });
    }
});

function initRealVisualizer() {
    const audioEl = document.querySelector('audio') || window.audio;
    if (!audioEl) return;

    if (!audioEl.visConnected) {
        try {
            if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();

            // 1. Create the Visualizer Node
            analyser = audioCtx.createAnalyser();
            analyser.fftSize = 128;
            analyser.smoothingTimeConstant = 0.7;

            // 2. Create the Audio Normalizer (Compressor) Node
            const compressor = audioCtx.createDynamicsCompressor();
            compressor.threshold.setValueAtTime(-24, audioCtx.currentTime);
            compressor.knee.setValueAtTime(30, audioCtx.currentTime);
            compressor.ratio.setValueAtTime(12, audioCtx.currentTime);
            compressor.attack.setValueAtTime(0.003, audioCtx.currentTime);
            compressor.release.setValueAtTime(0.25, audioCtx.currentTime);

            // 3. Daisy-chain them! Audio Element -> Compressor -> Analyzer -> Speakers
            mediaSource = audioCtx.createMediaElementSource(audioEl);
            mediaSource.connect(compressor);
            compressor.connect(analyser);
            analyser.connect(audioCtx.destination);

            audioEl.visConnected = true;
            console.log("🔊 Smart Normalizer & Visualizer chain connected!");
            audioEl.visConnected = true;
            visDataArray = new Uint8Array(analyser.frequencyBinCount);
            canvasLeft = document.getElementById('vis-canvas-left');
            canvasRight = document.getElementById('vis-canvas-right');
            if (canvasLeft && canvasRight) {
                ctxLeft = canvasLeft.getContext('2d');
                ctxRight = canvasRight.getContext('2d');
            }
        } catch (e) { console.error("Audio Context Error:", e); }
    }

    if (!isDrawingWaveform) {
        isDrawingWaveform = true;
        drawRealWaveform();
    }
}

function drawRealWaveform() {
    // 🔥 PERFORMANCE FIX: If we aren't in Cyberpunk mode, KILL THE LOOP ENTIRELY!
    if (!document.body.classList.contains('imm-layout-1')) {
        isDrawingWaveform = false;
        if (ctxLeft && ctxRight) {
            ctxLeft.clearRect(0, 0, canvasLeft.width, canvasLeft.height);
            ctxRight.clearRect(0, 0, canvasRight.width, canvasRight.height);
        }
        return; // Stops requesting new frames!
    }

    // Schedule the next frame only if we made it past the sleep check
    requestAnimationFrame(drawRealWaveform);

    if (!visDataArray) return;
    analyser.getByteFrequencyData(visDataArray);

    ctxLeft.clearRect(0, 0, canvasLeft.width, canvasLeft.height);
    ctxRight.clearRect(0, 0, canvasRight.width, canvasRight.height);

    // Dark colors ONLY: keep inside fill alpha low (0.32) to match OG overlay darkness, lift only the outline
    const fillStartAlpha = isDarkVisColor ? ' 0.32)' : ' 0.8)';

    let gradLeft = ctxLeft.createLinearGradient(canvasLeft.width, 0, 0, 0);
    gradLeft.addColorStop(0, activeVisColor + fillStartAlpha);
    gradLeft.addColorStop(1, activeVisColor + ' 0.0)');

    let gradRight = ctxRight.createLinearGradient(0, 0, canvasRight.width, 0);
    gradRight.addColorStop(0, activeVisColor + fillStartAlpha);
    gradRight.addColorStop(1, activeVisColor + ' 0.0)');

    ctxLeft.fillStyle = gradLeft; ctxRight.fillStyle = gradRight;
    ctxLeft.lineWidth = isDarkVisColor ? 2 : 3; ctxLeft.strokeStyle = activeVisOutline + ' 1)';
    ctxRight.lineWidth = isDarkVisColor ? 2 : 3; ctxRight.strokeStyle = activeVisOutline + ' 1)';

    const usefulData = visDataArray.slice(2, 45);
    const sliceHeight = canvasLeft.height / (usefulData.length - 1);
    let pointsLeft = [], pointsRight = [];

    // Check if the audio is mostly silent. If so, draw a flat line and skip the expensive bezier curves!
    let totalActivity = 0;

    for (let i = 0; i < usefulData.length; i++) {
        let rawVal = usefulData[i];
        if (rawVal < 20) rawVal = 0;
        totalActivity += rawVal;
        let v = Math.pow(rawVal / 255, 1.5);
        let spikeWidth = v * canvasLeft.width;
        let y = i * sliceHeight;
        pointsLeft.push({ x: canvasLeft.width - spikeWidth, y: y });
        pointsRight.push({ x: spikeWidth, y: y });
    }

    // 🔥 PERFORMANCE FIX: If it's pure silence, skip drawing entirely to save GPU processing
    if (totalActivity === 0) return;

    function drawSmoothCurve(ctx, points, isLeft) {
        ctx.beginPath();
        if (isLeft) { ctx.moveTo(canvasLeft.width, points[0].y); ctx.lineTo(points[0].x, points[0].y); }
        else { ctx.moveTo(0, points[0].y); ctx.lineTo(points[0].x, points[0].y); }
        for (let i = 0; i < points.length - 1; i++) {
            let p0 = points[i], p1 = points[i + 1];
            let midX = (p0.x + p1.x) / 2, midY = (p0.y + p1.y) / 2;
            ctx.quadraticCurveTo(p0.x, p0.y, midX, midY);
        }
        let lastP = points[points.length - 1]; ctx.lineTo(lastP.x, lastP.y);
        if (isLeft) { ctx.lineTo(canvasLeft.width, lastP.y); ctx.lineTo(canvasLeft.width, points[0].y); }
        else { ctx.lineTo(0, lastP.y); ctx.lineTo(0, points[0].y); }
        ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
        for (let i = 0; i < points.length - 1; i++) {
            let p0 = points[i], p1 = points[i + 1];
            let midX = (p0.x + p1.x) / 2, midY = (p0.y + p1.y) / 2;
            ctx.quadraticCurveTo(p0.x, p0.y, midX, midY);
        }
        ctx.lineTo(lastP.x, lastP.y); ctx.stroke();
    }

    drawSmoothCurve(ctxLeft, pointsLeft, true);
    drawSmoothCurve(ctxRight, pointsRight, false);
}

// Auto-restart audio context chain when audio plays
document.addEventListener('DOMContentLoaded', () => {
    const playerEl = document.getElementById('player');
    if (playerEl) {
        playerEl.addEventListener('playing', () => {
            // 🔥 ALWAYS initialize the chain so the Normalizer kicks in
            initRealVisualizer();

            // But ONLY start the heavy drawing loop if we are in Cyberpunk mode
            if (document.body.classList.contains('imm-layout-1')) {
                isDrawingWaveform = false;
                drawRealWaveform();
            }
        });
    }
});

//yo
// ==========================================
// --- ONLINE MODE LOGIC ---
// ==========================================
function syncOnlineModeUI() {
    const isOnline = window.isOnlineMode;
    const knob = document.getElementById('online-mode-knob');
    const bg = document.getElementById('online-mode-switch');
    const icon = document.getElementById('online-mode-icon');
    if (knob && bg && icon) {
        if (isOnline) {
            knob.style.left = '18px';
            knob.style.background = 'white';
            bg.style.background = 'var(--accent)';
            icon.innerText = 'cloud';
            icon.style.color = 'var(--accent)';
        } else {
            knob.style.left = '2px';
            knob.style.background = '#888';
            bg.style.background = 'rgba(255,255,255,0.1)';
            icon.innerText = 'cloud_off';
            icon.style.color = 'var(--dim)';
        }
    }
    
    // Dynamically apply CSS hiding
    document.body.classList.toggle('online-mode-active', isOnline);

    // Dynamically move search bar
    const searchWrap = document.querySelector('.sidebar-search-wrap');
    const topNav = document.querySelector('.top-nav-bar');
    const sidebar = document.querySelector('.sidebar');
    
    if (searchWrap && topNav && sidebar) {
        if (isOnline) {
            // Move to center top nav
            searchWrap.style.margin = '0 20px';
            searchWrap.style.flex = '1';
            searchWrap.style.maxWidth = '500px';
            searchWrap.style.position = 'relative';
            const input = searchWrap.querySelector('input');
            if(input) {
                input.style.width = '100%';
                input.style.background = 'rgba(255,255,255,0.1)';
                input.style.border = '1px solid rgba(255,255,255,0.1)';
                input.style.padding = '10px 10px 10px 40px';
                input.style.borderRadius = '20px';
            }
            const icon = searchWrap.querySelector('.material-icons-round');
            if (icon) {
                icon.style.position = 'absolute';
                icon.style.left = '12px';
                icon.style.top = '50%';
                icon.style.transform = 'translateY(-50%)';
            }
            
            // Insert it into top-nav before the history button
            topNav.insertBefore(searchWrap, topNav.lastElementChild);
        } else {
            // Move back to sidebar
            searchWrap.style = 'position: relative;';
            const input = searchWrap.querySelector('input');
            if (input) {
                input.style = ''; // Reset inline styles
            }
            const icon = searchWrap.querySelector('.material-icons-round');
            if (icon) {
                icon.style = ''; // Reset inline styles
            }
            
            // Insert it back below sidebar menu
            const sidebarMenu = sidebar.querySelector('.sidebar-menu');
            if (sidebarMenu) {
                sidebarMenu.insertAdjacentElement('afterend', searchWrap);
            }
        }
    }

    if (typeof loadHomepage === 'function') loadHomepage();
}

window.toggleOnlineMode = function () {
    // Save current state before switching
    if (typeof saveState === 'function') saveState();

    window.isOnlineMode = !window.isOnlineMode;
    localStorage.setItem('isOnlineMode', window.isOnlineMode);

    // Swap queues globally
    if (window.isOnlineMode) {
        queue = typeof onlineQueue !== 'undefined' ? onlineQueue : [];
        curIdx = typeof onlineCurIdx !== 'undefined' ? onlineCurIdx : 0;
    } else {
        queue = typeof normalQueue !== 'undefined' ? normalQueue : [];
        curIdx = typeof normalCurIdx !== 'undefined' ? normalCurIdx : 0;
    }

    syncOnlineModeUI();
    if (typeof draw === 'function') draw();
    
    // Update player labels if queue swapped
    if (queue.length > 0 && typeof currentSongId !== 'undefined') {
        const s = queue[curIdx];
        if (s && document.getElementById('cur-t')) document.getElementById('cur-t').innerText = s.t;
        if (s && document.getElementById('cur-a')) document.getElementById('cur-a').innerText = s.a;
    } else {
        if (document.getElementById('cur-t')) document.getElementById('cur-t').innerText = "Nothing Playing";
        if (document.getElementById('cur-a')) document.getElementById('cur-a').innerText = "";
    }

    if (typeof showToast === 'function') {
        showToast(window.isOnlineMode ? '🌐 Online Mode Enabled' : '🔌 Offline Mode (Local Only)');
    }
};

window.addEventListener('load', syncOnlineModeUI);
