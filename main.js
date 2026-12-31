process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';
const { app, BrowserWindow, powerSaveBlocker, globalShortcut, ipcMain, session } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { fork } = require('child_process');
const http = require('http');
const ytdlRaw = require('youtube-dl-exec');

// 🔥 ASAR PATH FIX: Redirect Electron to the real unpacked binary folder on the hard drive
let ytBinPath = ytdlRaw.constants.YOUTUBE_DL_PATH;
if (ytBinPath && ytBinPath.includes('app.asar')) {
    ytBinPath = ytBinPath.replace('app.asar', 'app.asar.unpacked');
}
const youtubeDl = ytdlRaw.create(ytBinPath);

app.commandLine.appendSwitch('js-flags', '--optimize_for_size --max_old_space_size=256');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

let win;
const gotTheLock = app.requestSingleInstanceLock();

function fastDownload(urlStr, destPath, isAudio, event) {
    return new Promise((resolve, reject) => {
        let totalBytes = 0;
        let downloaded = 0;
        const numConnections = 8;
        const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' };

        const getStreamInfo = (dUrl) => {
            const lib = dUrl.startsWith('https') ? https : http;
            const req = lib.get(dUrl, { headers }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    res.destroy();
                    return getStreamInfo(new URL(res.headers.location, dUrl).href);
                }
                if (res.statusCode >= 400) {
                    res.destroy();
                    return reject(new Error('HTTP ' + res.statusCode));
                }
                
                const length = parseInt(res.headers['content-length'], 10) || 0;
                const acceptRanges = res.headers['accept-ranges'] === 'bytes';
                
                if (length < 1024 * 1024 || !acceptRanges) {
                    totalBytes = length;
                    const file = fs.createWriteStream(destPath);
                    res.on('data', c => {
                        downloaded += c.length;
                        if (totalBytes && isAudio && event) event.sender.send('download-progress', Math.round((downloaded / totalBytes) * 100));
                    });
                    res.pipe(file);
                    file.on('finish', () => file.close(resolve));
                } else {
                    res.destroy();
                    totalBytes = length;
                    const chunkSize = Math.ceil(length / numConnections);

                    const fd = fs.openSync(destPath, 'w');
                    fs.writeSync(fd, Buffer.alloc(1), 0, 1, length - 1);
                    fs.closeSync(fd);

                    const downloadChunk = (index) => {
                        return new Promise((resChunk, rejChunk) => {
                            const start = index * chunkSize;
                            const end = index === numConnections - 1 ? length - 1 : (start + chunkSize - 1);
                            const chunkHeaders = { ...headers, 'Range': `bytes=${start}-${end}` };
                            
                            lib.get(dUrl, { headers: chunkHeaders }, (resRange) => {
                                if (resRange.statusCode >= 400) return rejChunk(new Error('Chunk HTTP ' + resRange.statusCode));
                                
                                const fileStream = fs.createWriteStream(destPath, { flags: 'r+', start: start });
                                resRange.on('data', c => {
                                    downloaded += c.length;
                                    if (isAudio && event) event.sender.send('download-progress', Math.round((downloaded / totalBytes) * 100));
                                });
                                resRange.pipe(fileStream);
                                fileStream.on('finish', () => fileStream.close(resChunk));
                            }).on('error', rejChunk);
                        });
                    };

                    const promises = [];
                    for (let i = 0; i < numConnections; i++) {
                        promises.push(downloadChunk(i));
                    }

                    Promise.all(promises).then(resolve).catch(reject);
                }
            }).on('error', reject);
        };

        getStreamInfo(urlStr);
    });
}

// ==========================================
// --- YT-DLP CACHED STREAM SERVER (CORS SAFE) --
// ==========================================
let ytStreamPort = 0;
const SLEEP_CACHE_DIR = path.join(app.getPath('temp'), 'mpm-sleep-cache');
const sleepDiskCache = new Map(); // ytId/key -> local .m4a filePath
let sleepPrecacheToken = 0;

function clearSleepCacheDir() {
    sleepPrecacheToken++;
    sleepDiskCache.clear();
    try {
        if (fs.existsSync(SLEEP_CACHE_DIR)) {
            fs.rmSync(SLEEP_CACHE_DIR, { recursive: true, force: true });
        }
    } catch (e) {}
}

function serveLocalCachedAudio(filePath, req, res) {
    try {
        const stat = fs.statSync(filePath);
        const total = stat.size;
        const baseHeaders = {
            'Content-Type': 'audio/mp4',
            'Access-Control-Allow-Origin': '*',
            'Accept-Ranges': 'bytes'
        };
        const range = req.headers['range'];
        if (range) {
            const match = range.match(/bytes=(\d+)-(\d*)/);
            if (match) {
                const start = parseInt(match[1], 10);
                const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
                if (start >= total) {
                    res.writeHead(416, { 'Content-Range': `bytes */${total}` });
                    res.end();
                    return;
                }
                res.writeHead(206, {
                    ...baseHeaders,
                    'Content-Range': `bytes ${start}-${end}/${total}`,
                    'Content-Length': (end - start) + 1
                });
                const stream = fs.createReadStream(filePath, { start, end });
                stream.pipe(res);
                req.on('close', () => stream.destroy());
                return;
            }
        }
        res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
        const stream = fs.createReadStream(filePath);
        stream.pipe(res);
        req.on('close', () => stream.destroy());
    } catch (e) {
        if (!res.headersSent) res.writeHead(500);
        res.end();
    }
}

function startYTStreamServer() {
    const urlCache = new Map(); // ytId → { url, expiresAt }
    const CACHE_TTL = 4 * 60 * 60 * 1000; // 4 hours
    let activeYtdlpCalls = 0;
    const MAX_CONCURRENT_YTDLP = 2; // Prevents the death spiral
    let consecutiveFailures = 0;
    const FAIL_THRESHOLD = 3; // Flush entire cache after this many consecutive 500s
    let ytBotCooldownUntil = 0;

    // Expose cache flush for IPC
    global.flushYTCache = () => {
        urlCache.clear();
        consecutiveFailures = 0;
        ytBotCooldownUntil = 0;
        console.log('[YT Stream] Cache flushed manually via IPC');
    };

    const server = http.createServer(async (req, res) => {
        const ytId = decodeURIComponent(req.url.slice(1));
        if (!ytId) { res.writeHead(400); res.end(); return; }

        try {
            // ── 0. SLEEP TIMER OFFLINE DISK CACHE (works even with Wi-Fi 100% OFF!) ──
            const offlineFile = sleepDiskCache.get(ytId);
            if (offlineFile && fs.existsSync(offlineFile)) {
                console.log(`[YT Stream Offline Cache] Serving ${ytId} from disk`);
                return serveLocalCachedAudio(offlineFile, req, res);
            }

            let audioUrl = null;
            const cached = urlCache.get(ytId);

            // ── 1. CHECK CACHE FIRST ──
            if (cached && cached.expiresAt > Date.now()) {
                audioUrl = cached.url;
            } else {
                // ── 1b. BOT-CHECK COOLDOWN GUARD (stop hammering YouTube while cooling down!) ──
                if (Date.now() < ytBotCooldownUntil) {
                    console.warn(`[YT Stream] Cooling down after YouTube bot-check — skipping ${ytId}`);
                    if (!res.headersSent) res.writeHead(429);
                    res.end();
                    return;
                }

                // ── 2. CONCURRENCY GUARD ──
                if (activeYtdlpCalls >= MAX_CONCURRENT_YTDLP) {
                    console.warn(`[YT Stream] Too busy, rejecting ${ytId}`);
                    if (!res.headersSent) res.writeHead(503);
                    res.end();
                    return;
                }

                activeYtdlpCalls++;
                try {
                    const rawUrl = await youtubeDl(`https://www.youtube.com/watch?v=${ytId}`, {
                        format: 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio',
                        getUrl: true,
                        noWarnings: true,
                        noCheckCertificates: true,
                        impersonate: 'chrome',
                    });
                    audioUrl = (rawUrl || '').trim().split('\n')[0];
                    if (audioUrl) {
                        urlCache.set(ytId, { url: audioUrl, expiresAt: Date.now() + CACHE_TTL });
                        consecutiveFailures = 0; // Reset on success
                        ytBotCooldownUntil = 0;
                        console.log(`[YT Stream OK] ${ytId} — cached for 4hrs`);
                    }
                } finally {
                    activeYtdlpCalls--;
                }
            }

            if (!audioUrl || !audioUrl.startsWith('http')) throw new Error('No URL returned');

            // ── 3. PROXY THE STREAM (Fixes the CORS Visualizer Bug!) ──
            const urlObj = new URL(audioUrl);
            const lib = urlObj.protocol === 'https:' ? https : http;
            
            const reqHeaders = {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Referer': 'https://www.youtube.com/',
                'Origin': 'https://www.youtube.com'
            };
            if (req.headers['range']) reqHeaders['Range'] = req.headers['range']; // Allows skipping/seeking

            lib.get({
                hostname: urlObj.hostname,
                path: urlObj.pathname + urlObj.search,
                headers: reqHeaders
            }, (proxyRes) => {
                // If YouTube rejected the cached URL (expired/blocked), purge it so next request gets a fresh one
                if (proxyRes.statusCode === 403 || proxyRes.statusCode === 410) {
                    urlCache.delete(ytId);
                    console.warn(`[YT Stream] Cached URL for ${ytId} returned ${proxyRes.statusCode}, purged from cache`);
                }

                // Attach CORS headers so Web Audio API (Visualizer) doesn't output zeroes
                const resHeaders = {
                    'Content-Type': proxyRes.headers['content-type'] || 'audio/webm',
                    'Access-Control-Allow-Origin': '*', 
                    'Accept-Ranges': 'bytes',
                };
                if (proxyRes.headers['content-length']) resHeaders['Content-Length'] = proxyRes.headers['content-length'];
                if (proxyRes.headers['content-range']) resHeaders['Content-Range'] = proxyRes.headers['content-range'];

                res.writeHead(proxyRes.statusCode, resHeaders);
                proxyRes.pipe(res);
                req.on('close', () => proxyRes.destroy());
            }).on('error', (e) => {
                console.error('[YT Proxy error]', e.message);
                if (!res.headersSent) res.writeHead(500);
                res.end();
            });

        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            console.error('[YT Stream failed]', msg);
            if (/sign in to confirm|not a bot|too many requests|\b429\b/i.test(msg)) {
                ytBotCooldownUntil = Date.now() + 20000;
                consecutiveFailures = 0;
                console.warn('[YT Bot Check] Pausing yt-dlp calls for 20s to avoid extending YouTube cooldown');
                if (win && !win.isDestroyed()) {
                    win.webContents.send('yt-bot-cooldown');
                }
                if (!res.headersSent) res.writeHead(429);
                res.end();
                return;
            }
            consecutiveFailures++;
            if (consecutiveFailures >= FAIL_THRESHOLD) {
                console.warn(`[YT Stream] ${consecutiveFailures} consecutive failures — flushing entire URL cache`);
                urlCache.clear();
                consecutiveFailures = 0;
            }
            if (!res.headersSent) res.writeHead(500);
            res.end();
        }
    });

    server.listen(0, '127.0.0.1', () => {
        ytStreamPort = server.address().port;
        console.log(`[YT Stream Server] port ${ytStreamPort}`);
    });
}

// 🔥 Start it ONLY ONCE
startYTStreamServer();
ipcMain.handle('get-yt-stream-port', () => ytStreamPort);
ipcMain.handle('yt-stream-ready', () => ytStreamPort > 0);
ipcMain.handle('flush-yt-cache', () => { if (global.flushYTCache) global.flushYTCache(); return true; });

ipcMain.handle('clear-sleep-cache', () => {
    clearSleepCacheDir();
    return true;
});

ipcMain.handle('precache-sleep-songs', async (event, items) => {
    const token = ++sleepPrecacheToken;
    if (!Array.isArray(items) || items.length === 0) return { cached: 0, total: 0, map: {} };
    try { fs.mkdirSync(SLEEP_CACHE_DIR, { recursive: true }); } catch (e) {}

    let cachedCount = 0;
    const resultMap = {};
    for (let i = 0; i < items.length; i++) {
        if (token !== sleepPrecacheToken) break; // Superseded or cleared
        const item = items[i];
        if (!item || !item.key) continue;
        const safeName = String(item.key).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
        const destPath = path.join(SLEEP_CACHE_DIR, `${safeName}.m4a`);

        // Reuse already downloaded file in this session
        const existing = sleepDiskCache.get(item.key);
        if (existing && fs.existsSync(existing) && fs.statSync(existing).size > 1024) {
            cachedCount++;
            resultMap[item.key] = existing;
            continue;
        }

        const sourceUrl = item.ytId
            ? `http://127.0.0.1:${ytStreamPort}/${encodeURIComponent(item.ytId)}`
            : item.url;
        if (!sourceUrl || !sourceUrl.startsWith('http')) continue;

        try {
            await fastDownload(sourceUrl, destPath, false, null);
            if (token !== sleepPrecacheToken) {
                try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (e) {}
                break;
            }
            if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1024) {
                sleepDiskCache.set(item.key, destPath);
                if (item.ytId) sleepDiskCache.set(item.ytId, destPath);
                resultMap[item.key] = destPath;
                cachedCount++;
                console.log(`[Sleep Cache OK] ${item.key} -> ${destPath}`);
            }
        } catch (err) {
            console.warn(`[Sleep Cache Skip] ${item.key}:`, err.message);
            try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (e) {}
        }

        // Small spacing between uncached downloads so we don't spam YouTube
        if (i < items.length - 1 && token === sleepPrecacheToken) {
            await new Promise(r => setTimeout(r, 400));
        }
    }

    return { cached: cachedCount, total: items.length, map: resultMap };
});


if (!gotTheLock) {
  app.quit(); 
} else {
  app.whenReady().then(async () => {
    // Forces the app to use Cloudflare & Google DNS, ignoring the local Wi-Fi entirely.
    app.configureHostResolver({
      secureDnsMode: 'secure',
      secureDnsServers: [
        'https://dns.google/dns-query'
      ]
    });
    
    // Clean up any stale Sleep Timer cache from a previous crashed session
    clearSleepCacheDir();

    // Destroy poisoned cookies for clean anonymous scraping
    const cookiePath = path.join(app.getPath('userData'), 'yt-cookies.json');
    if (fs.existsSync(cookiePath)) {
        try { fs.unlinkSync(cookiePath); } catch(e) {}
    }

    // 🔥 AUTO-UPDATE yt-dlp silently on every startup (prevents YouTube breakage)
    try {
        const { execFile } = require('child_process');
        if (ytBinPath && fs.existsSync(ytBinPath)) {
            execFile(ytBinPath, ['--update-to', 'nightly'], { timeout: 30000 }, (err, stdout) => {
                if (err) console.warn('[yt-dlp update] Skipped:', err.message);
                else console.log('[yt-dlp update]', (stdout || '').trim().split('\n').pop());
            });
        }
    } catch(e) { console.warn('[yt-dlp update] Failed:', e.message); }

    // 🔥 GLOBALIZE YT MUSIC: Initialize once to prevent rate-limit crashes
    const YTMusic = require('ytmusic-api');
    const globalYtMusic = new YTMusic();
    let isGlobalYtReady = false;

    // ── 1. The YT Music Scraper (Direct paginated browse parser for accurate artist names + >100 songs) ──
    ipcMain.handle('get-yt-playlist', async (event, rawId) => {
        try {
            let playlistId = rawId;
            if (playlistId.startsWith('VL')) playlistId = playlistId.substring(2);

            if (!isGlobalYtReady) {
                await globalYtMusic.initialize();
                isGlobalYtReady = true;
            }

            const browseId = 'VL' + playlistId;
            const data = await globalYtMusic.constructRequest('browse', { browseId });

            // Extract playlist title from header
            let title = null;
            const findTitle = (o) => {
                if (!o || typeof o !== 'object' || title) return;
                if (o.musicResponsiveHeaderRenderer?.title?.runs) {
                    title = o.musicResponsiveHeaderRenderer.title.runs.map(r => r.text).join('');
                    return;
                }
                if (o.musicDetailHeaderRenderer?.title?.runs) {
                    title = o.musicDetailHeaderRenderer.title.runs.map(r => r.text).join('');
                    return;
                }
                for (const k of Object.keys(o)) findTitle(o[k]);
            };
            findTitle(data);

            // Extract playlist shelf strictly (avoids suggested/recommended tracks below playlist)
            let shelf = null;
            const findShelf = (o) => {
                if (!o || typeof o !== 'object' || shelf) return;
                if (o.musicPlaylistShelfRenderer) {
                    shelf = o.musicPlaylistShelfRenderer;
                    return;
                }
                for (const k of Object.keys(o)) findShelf(o[k]);
            };
            findShelf(data);

            if (!shelf || !Array.isArray(shelf.contents)) return null;

            const getContToken = (arr) => {
                for (const c of (arr || [])) {
                    const tok = c?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
                    if (tok) return tok;
                }
                return null;
            };

            const rows = shelf.contents.map(c => c.musicResponsiveListItemRenderer).filter(Boolean);
            let contToken = getContToken(shelf.contents);
            let pageCount = 1;

            while (contToken && pageCount < 50) {
                pageCount++;
                const nextData = await globalYtMusic.constructRequest('browse', { continuation: contToken });
                const contItems = (nextData.onResponseReceivedActions || [])
                    .flatMap(a => a.appendContinuationItemsAction?.continuationItems || []);
                rows.push(...contItems.map(c => c.musicResponsiveListItemRenderer).filter(Boolean));
                contToken = getContToken(contItems);
            }

            const stripTopic = (s) => (s || '')
                .replace(/\s*[-–—•·|]\s*topic\b/gi, '')
                .replace(/\s*\(\s*topic\s*\)|\s*\[\s*topic\s*\]/gi, '')
                .trim();

            const songs = rows.map(item => {
                const videoId = item.playlistItemData?.videoId
                    || item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId;
                if (!videoId) return null;

                const cols = item.flexColumns || [];
                const songTitle = (cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [])
                    .map(r => r.text).join('').trim();
                if (!songTitle) return null;

                const col1Runs = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
                // Prefer explicit artist browse endpoints; fallback to text before "•" separator
                let artistNames = col1Runs
                    .filter(r => r.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_ARTIST')
                    .map(r => stripTopic(r.text))
                    .filter(Boolean);
                if (artistNames.length === 0) {
                    const beforeDot = [];
                    for (const r of col1Runs) {
                        const txt = (r.text || '').trim();
                        if (txt === '•' || txt === '·') break;
                        if (txt && !/^[,&]$/.test(txt)) beforeDot.push(stripTopic(txt));
                    }
                    artistNames = beforeDot.filter(Boolean);
                }
                const finalArtists = artistNames.length > 0 ? artistNames : ['Unknown Artist'];

                const thumbs = item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
                let thumbUrl = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
                // Upgrade tiny YT Music square thumbnails (e.g. w120-h120) to crisp high-res square art
                if (thumbUrl.includes('googleusercontent.com') && /=w\d+-h\d+/.test(thumbUrl)) {
                    thumbUrl = thumbUrl.replace(/=w\d+-h\d+/, '=w544-h544');
                }

                return {
                    name: songTitle,
                    artists: finalArtists.map(a => ({ name: a })),
                    thumbnails: [{ url: thumbUrl }],
                    ytId: videoId
                };
            }).filter(Boolean);

            if (songs.length === 0) return null;

            return {
                title: title || 'YouTube Playlist',
                name: title || 'YouTube Playlist',
                songs
            };
        } catch (e) {
            console.warn('ytmusic-api playlist fetch failed:', e.message);
            return null;
        }
    });

    // ── 2. The Bulletproof yt-dlp Fallback (No API Limits) ──
    ipcMain.handle('get-yt-playlist-ytdlp', async (event, rawId) => {
        try {
            // 🔥 THE BYPASS: Clean the ID here too
            let playlistId = rawId;
            if (playlistId.startsWith('VL')) playlistId = playlistId.substring(2);

            // youtubeDl is declared at top of file with ASAR fix already applied
            const result = await youtubeDl(
                `https://www.youtube.com/playlist?list=${playlistId}`,
                {
                    flatPlaylist: true,
                    dumpSingleJson: true,
                    noWarnings: true,
                    noCheckCertificate: true,
                    ignoreErrors: true,
                    noCacheDir: true,
                    impersonate: 'chrome',
                }
            );

            if (!result || !result.entries) return null;

            return {
                title: result.title,
                name:  result.title,
                // Filter out any null entries caused by deleted videos
                songs: result.entries.filter(entry => entry && entry.title).map(entry => ({
                    name:       entry.title,
                    artists:    [{ name: (entry.uploader || entry.channel || 'Unknown Artist').replace(/\s*[-–—•·|]\s*topic\b/gi, '').replace(/\s*\(\s*topic\s*\)|\s*\[\s*topic\s*\]/gi, '').trim() || 'Unknown Artist' }],
                    thumbnails: [{ url: entry.thumbnail || `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg` }],
                    ytId: entry.id
                }))
            };
        } catch (e) {
            console.error('yt-dlp playlist fetch failed:', e.message);
            return null;
        }
    });

    // ── 3. YT Music Global Search (Moved to backend to fix RED header errors) ──
    ipcMain.handle('search-yt-music', async (event, query) => {
        try {
            if (!isGlobalYtReady) {
                await globalYtMusic.initialize();
                isGlobalYtReady = true;
            }
            const results = await globalYtMusic.searchSongs(query);
            
            // Block YouTube Shorts/snippets (<50s) and prioritize official audio-only YT Music SONG entries first
            const filtered = results.filter(song => {
                if (!song.duration) return true;
                return song.duration >= 50;
            });
            return filtered.sort((a, b) => {
                const aIsSong = a.type === 'SONG' ? 0 : 1;
                const bIsSong = b.type === 'SONG' ? 0 : 1;
                return aIsSong - bIsSong;
            });
            
        } catch (e) {
            console.error('ytmusic-api search failed:', e.message);
            return [];
        }
    });

    // ==========================================
    // --- CLEANUP WEIRD YTDL CACHE FILES ---
    // ==========================================
    fs.readdirSync(__dirname).forEach(file => {
        if (file.endsWith('-player-script.js')) {
            try { fs.unlinkSync(path.join(__dirname, file)); } catch(e) {}
        }
    });

    ipcMain.handle('download-song-with-metadata', async (event, songInfo) => {
        const { dialog } = require('electron');
        const defaultPath = path.join(app.getPath('downloads'), `${songInfo.artist} - ${songInfo.title}.mp3`.replace(/[\\/:*?"<>|]/g, ''));
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
            title: 'Save Song',
            defaultPath: defaultPath,
            filters: [{ name: 'Audio', extensions: ['mp3', 'm4a'] }]
        });
        
        if (canceled || !filePath) return { success: false, error: 'Cancelled' };

        try {
            const tempAudioPath = path.join(app.getPath('temp'), 'dl-audio-' + Date.now() + '.m4a');
            
            const downloadWithRedirect = (urlStr, destPath, isAudio) => {
                return fastDownload(urlStr, destPath, isAudio, event);
            };

            let downloadUrl = songInfo.url;
            console.log(`[Download Request] Original URL: ${downloadUrl}`);
            console.log(`[Download Request] Current Stream Port: ${ytStreamPort}`);
            
            // Fix stale port issues if downloading a song queued in a previous session
            if (typeof downloadUrl === 'string' && downloadUrl.includes('127.0.0.1:') && ytStreamPort) {
                downloadUrl = downloadUrl.replace(/127\.0\.0\.1:\d+/, `127.0.0.1:${ytStreamPort}`);
                console.log(`[Download Request] Replaced URL: ${downloadUrl}`);
            }

            console.log(`[Download Request] Proceeding to download audio from: ${downloadUrl}`);
            await downloadWithRedirect(downloadUrl, tempAudioPath, true);
            
            let ffmpegPath = 'ffmpeg';
            try { 
                let rawFfmpeg = require('ffmpeg-static'); 
                if (rawFfmpeg.includes('app.asar')) {
                    rawFfmpeg = rawFfmpeg.replace('app.asar', 'app.asar.unpacked');
                }
                ffmpegPath = rawFfmpeg.replace(/\\/g, '/');
            } catch(e) {}

            const cp = require('child_process');
            const util = require('util');
            const execAsync = util.promisify(cp.exec);

            let tempThumbPath = null;
            if (songInfo.cover) {
                tempThumbPath = path.join(app.getPath('temp'), 'temp-cover-' + Date.now() + '.jpg');
                await downloadWithRedirect(songInfo.cover, tempThumbPath, false);
            }

            const isMp3 = filePath.toLowerCase().endsWith('.mp3');
            
            let cmd = `"${ffmpegPath}" -y -i "${tempAudioPath}"`;
            if (tempThumbPath) {
                cmd += ` -i "${tempThumbPath}" -map 0:a -map 1:v`;
            } else {
                cmd += ` -map 0:a`;
            }
            
            if (isMp3) {
                // If saved as mp3, we must transcode audio (since source is likely AAC/M4A) and use ID3v2.3 for Windows Explorer
                cmd += ` -c:a libmp3lame -b:a 320k`;
                if (tempThumbPath) {
                    cmd += ` -c:v mjpeg -id3v2_version 3 -metadata:s:v title="Album cover" -metadata:s:v comment="Cover (front)"`;
                } else {
                    cmd += ` -id3v2_version 3`;
                }
            } else {
                // For M4A, we copy audio but MUST use mjpeg for the video stream so Windows Explorer sees the cover
                cmd += ` -c:a copy`;
                if (tempThumbPath) {
                    cmd += ` -c:v mjpeg -disposition:v:0 attached_pic`;
                }
            }
            
            const safeTitle = (songInfo.title || 'Unknown').replace(/"/g, '\\"');
            const safeArtist = (songInfo.artist || 'Unknown Artist').replace(/"/g, '\\"');
            cmd += ` -threads 0 -metadata title="${safeTitle}" -metadata artist="${safeArtist}" -metadata album="${safeTitle}" "${filePath}"`;

            // Tell the UI that we are now in the slow processing phase
            if (event) {
                const processMsg = isMp3 ? "Converting to MP3..." : "Embedding Metadata & Art...";
                event.sender.send('download-status', processMsg);
            }

            // Execute FFmpeg and parse progress
            await new Promise((resolve, reject) => {
                const ffmpegProcess = cp.exec(cmd);
                
                ffmpegProcess.stderr.on('data', (data) => {
                    const output = data.toString();
                    const timeMatch = output.match(/time=(\d{2}:\d{2}:\d{2}\.\d{2})/);
                    if (timeMatch && event) {
                        event.sender.send('download-status', `Converting to MP3: ${timeMatch[1].split('.')[0]}...`);
                    }
                });

                ffmpegProcess.on('close', (code) => {
                    if (code === 0) resolve();
                    else reject(new Error(`FFmpeg exited with code ${code}`));
                });

                ffmpegProcess.on('error', (err) => {
                    reject(err);
                });
            });

            try { fs.unlinkSync(tempAudioPath); } catch(e) {}
            if (tempThumbPath) {
                try { fs.unlinkSync(tempThumbPath); } catch(e) {}
            }

            return { success: true, filePath };
        } catch (error) {
            console.error("Download Error:", error);
            return { success: false, error: error.message };
        }
    });

    ipcMain.handle('reveal-in-folder', (event, targetPath) => {
        const { shell } = require('electron');
        if (targetPath && fs.existsSync(targetPath)) {
            shell.showItemInFolder(targetPath);
            return true;
        }
        return false;
    });

    ipcMain.handle('sleep-timer-action', (event, action) => {
        const { execFile } = require('child_process');
        if (action === 'close') {
            app.quit();
            return { success: true };
        }
        if (action === 'sleep') {
            if (process.platform === 'win32') {
                execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], (err) => {
                    if (err) console.warn('[Sleep Timer] Sleep failed:', err.message);
                });
                return { success: true };
            }
        }
        if (action === 'shutdown') {
            if (process.platform === 'win32') {
                execFile('shutdown', ['/s', '/t', '15'], (err) => {
                    if (err) console.warn('[Sleep Timer] Shutdown failed:', err.message);
                });
                return { success: true };
            }
        }
        return { success: false };
    });

    win = new BrowserWindow({
      width: 1250, height: 850, autoHideMenuBar: true, title: "Pro Media Player", icon: path.join(__dirname, 'icon.ico'),
      webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false }
    });
    win.removeMenu();
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
        win.webContents.toggleDevTools();
        event.preventDefault();
      }
    });

    // AUTO UPDATER
    autoUpdater.checkForUpdatesAndNotify();

    autoUpdater.on('update-available', () => {
        win.webContents.send('update-status', 'Downloading new update...');
    });

    autoUpdater.on('update-downloaded', () => {
        win.webContents.send('update-status', 'Update ready! Restarting in 5 seconds...');
        setTimeout(() => {
            autoUpdater.quitAndInstall();
        }, 5000);
    });

    // LOAD THE UI
    win.loadFile(path.join(__dirname, 'local', 'index.html'));
    powerSaveBlocker.start('prevent-app-suspension'); 

    win.webContents.on('did-finish-load', () => {
        const filePath = process.argv.find(arg => arg.toLowerCase().endsWith('.mp3'));
        if (filePath && fs.existsSync(filePath)) {
            win.webContents.send('open-external-file', filePath);
        }
    }); 

    // Handle second instance (restore window and handle file args)
    app.on('second-instance', (event, commandLine) => {
      if (win) {
        if (win.isMinimized()) win.restore();
        win.focus();
        
        const filePath = commandLine.pop();
        if (filePath && filePath.endsWith('.mp3')) {
          win.webContents.send('open-external-file', filePath);
        }
      }
    });
    
    // RESTORED KEYBOARD SHORTCUTS
    globalShortcut.register('MediaPlayPause', () => { if(win) win.webContents.executeJavaScript('if(typeof togglePlay === "function") togglePlay();'); });
    globalShortcut.register('MediaNextTrack', () => { if(win) win.webContents.executeJavaScript('if(typeof playNext === "function") playNext();'); });
    globalShortcut.register('MediaPreviousTrack', () => { if(win) win.webContents.executeJavaScript('if(typeof playPrev === "function") playPrev();'); });
    
  }); // <-- THIS is where app.whenReady() actually closes!
} // <-- THIS is where the else block closes!

app.on('will-quit', () => { globalShortcut.unregisterAll(); clearSleepCacheDir(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// For macOS file opening
app.on('open-file', (event, filePath) => {
  if (win) {
    win.webContents.send('open-external-file', filePath);
  }
});
