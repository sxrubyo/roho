'use strict';

(() => {
  const byId = (id) => document.getElementById(id);
  const pages = {
    control: byId('remoteConsole'),
    programaciones: byId('schedulesPage'),
    'mi-tv': byId('devicePage')
  };
  const pageLinks = [...document.querySelectorAll('[data-tv-route]')];
  const desktopControl = matchMedia('(min-width: 1021px)');
  for (const toggle of document.querySelectorAll('.launcher-heading button')) {
    const section = byId(toggle.getAttribute('aria-controls'));
    const syncVisibility = () => {
      section.hidden = desktopControl.matches && toggle.getAttribute('aria-expanded') === 'false';
    };
    toggle.addEventListener('click', () => {
      toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
      syncVisibility();
    });
    desktopControl.addEventListener('change', syncVisibility);
    syncVisibility();
  }
  function placeRoutineSection() {
    const section = byId('controlRoutines');
    if (desktopControl.matches) byId('controlNotice').before(section);
    else byId('remoteConsole').append(section);
  }
  placeRoutineSection();
  desktopControl.addEventListener('change', placeRoutineSection);
  let page = 'control';

  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.classList.add('ph');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#ph-' + name);
    svg.append(use);
    return svg;
  }

  function button(label, variant = 'quiet') {
    const element = node('button', 'product-button ' + variant, label);
    element.type = 'button';
    return element;
  }

  const noticeTimers = new WeakMap();
  function notice(id, message, error = false, duration = 0) {
    const element = byId(id);
    clearTimeout(noticeTimers.get(element));
    if (element.textContent !== message) element.textContent = message;
    element.dataset.tone = error ? 'error' : 'info';
    element.hidden = !message;
    element.toggleAttribute('data-brief', duration > 0);
    if (duration) noticeTimers.set(element, setTimeout(() => { element.hidden = true; }, duration));
  }

  async function api(route, method = 'GET', body = {}) {
    const options = { method, cache: 'no-store' };
    if (method !== 'GET') {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    let response;
    try { response = await fetch(window.rohoDeviceUrl('/api/' + route), options); }
    catch { throw new Error('Se perdió la conexión con Roho. Intenta de nuevo.'); }
    let result;
    try { result = await response.json(); }
    catch { throw new Error('No se pudo procesar la solicitud.'); }
    if (!response.ok) throw new Error(result.error || 'No se pudo completar el cambio.');
    return result;
  }

  const captureDialog = byId('captureDialog');
  const localCapture = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const preview = byId('tvPreview');
  const recordRoutine = byId('recordRoutine');
  let remoteState = null;
  const tileMenu = byId('appTileMenu');
  const controlApps = byId('controlApps');
  const defaultKeys = new Set([...controlApps.querySelectorAll('[data-app]:not(.added-tv-app)')].map(el => el.dataset.app));
  let menuTrigger = null;
  let menuDevice = null;

  controlApps.addEventListener('click', event => {
    const trigger = event.target.closest('.app-options');
    if (!trigger) return;
    menuTrigger?.setAttribute('aria-expanded', 'false');
    menuTrigger = trigger;
    menuDevice = remoteState?.deviceId;
    trigger.setAttribute('aria-expanded', 'true');
    tileMenu.setAttribute('aria-label', trigger.getAttribute('aria-label'));
    tileMenu.showPopover({ source: trigger });
    const edge = trigger.getBoundingClientRect();
    tileMenu.style.left = Math.max(6, Math.min(innerWidth - tileMenu.offsetWidth - 6, edge.right - tileMenu.offsetWidth)) + 'px';
    tileMenu.style.top = (edge.bottom + tileMenu.offsetHeight + 8 > innerHeight
      ? Math.max(6, edge.top - tileMenu.offsetHeight - 3) : edge.bottom + 3) + 'px';
    byId('openTileApp').focus({ preventScroll: true });
  });
  tileMenu.addEventListener('toggle', () => {
    if (tileMenu.matches(':popover-open')) return;
    menuTrigger?.setAttribute('aria-expanded', 'false');
    menuTrigger = null;
  });
  const dismissTileMenu = () => { if (tileMenu.matches(':popover-open')) tileMenu.hidePopover(); };
  window.addEventListener('resize', dismissTileMenu);
  window.addEventListener('hashchange', dismissTileMenu);
  document.addEventListener('scroll', dismissTileMenu, true);
  byId('openTileApp').onclick = () => {
    const tile = menuTrigger?.previousElementSibling;
    dismissTileMenu();
    if (tile?.isConnected && !tile.parentElement.hidden && remoteState?.deviceId === menuDevice) tile.click();
  };
  byId('removeTileApp').onclick = async () => {
    const key = menuTrigger?.previousElementSibling?.dataset.app;
    dismissTileMenu();
    if (!key || !menuDevice || menuDevice !== remoteState?.deviceId) {
      notice('controlNotice', 'Vincula tu televisor para guardar cambios en sus aplicaciones.', true);
      return;
    }
    try {
      await api('device/apps', 'PATCH', { deviceId: menuDevice, key, selected: false });
      if (document.activeElement === document.body) byId('addTvApp').focus({ preventScroll: true });
    } catch (error) { notice('controlNotice', error.message, true); }
  };
  const appsDialog = byId('tvAppsDialog');
  const appsList = byId('tvAppList');
  const appsSearch = byId('tvAppSearch');
  let library = null;
  let libraryRequest = 0;

  function appBrand(app) {
    const brand = node('span', 'tv-app-brand');
    brand.setAttribute('aria-hidden', 'true');
    const localLogo = ['youtube', 'netflix', 'spotify', 'disney', 'max', 'prime', 'appletv'].includes(app.key)
      ? '/logos/' + app.key + '.svg' : '';
    const image = document.createElement('img');
    image.alt = '';
    const initials = () => { brand.textContent = app.label.trim().slice(0, 2).toLocaleUpperCase('es'); };
    if (app.icon || localLogo) {
      brand.append(image);
      image.onerror = () => {
        if (localLogo && !image.classList.contains('local-brand')) {
          image.classList.add('local-brand');
          image.src = localLogo;
        } else initials();
      };
      if (!app.icon) image.classList.add('local-brand');
      image.src = app.icon || localLogo;
    } else initials();
    return brand;
  }

  function showLibrary() {
    const fold = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const query = fold(appsSearch.value.trim());
    const pinned = new Set(library.pinned.map(app => app.key));
    const entries = new Map(library.apps.map(app => [app.key, app]));
    for (const app of library.pinned) if (!entries.has(app.key)) entries.set(app.key, app);
    const rows = [];
    for (const app of entries.values()) {
      if (!fold(app.label).includes(query)) continue;
      const row = node('li', 'tv-app-row');
      const isDefault = defaultKeys.has(app.key);
      const selected = isDefault ? !library.hiddenApps?.includes(app.key) : pinned.has(app.key);
      row.append(appBrand(app), node('span', 'tv-app-name', app.label));
      if (app.fixed && !isDefault) row.append(node('small', '', 'En el control'));
      else {
        const action = button(selected ? 'Quitar' : 'Añadir', 'row-action');
        action.dataset.key = app.key;
        action.dataset.selected = String(selected);
        action.setAttribute('aria-label', (selected ? 'Quitar ' : 'Añadir ') + app.label);
        row.append(action);
      }
      rows.push(row);
    }
    appsList.replaceChildren(...rows);
    byId('tvAppStatus').textContent = !rows.length ? (query ? 'Sin coincidencias.' : 'El TV no informó aplicaciones disponibles.')
      : library.cached ? 'Mostrando la última lista recibida de este TV.' : '';
  }

  async function fetchLibrary() {
    const request = ++libraryRequest;
    library = null;
    appsList.replaceChildren();
    byId('retryTvApps').hidden = true;
    byId('tvAppStatus').textContent = 'Consultando las aplicaciones del TV…';
    try {
      const data = await api('device/apps');
      if (request !== libraryRequest) return;
      library = data;
      byId('retryTvApps').hidden = !data.cached;
      showLibrary();
    } catch (error) {
      if (request !== libraryRequest) return;
      byId('tvAppStatus').textContent = error.message;
      byId('retryTvApps').hidden = false;
    }
  }

  byId('addTvApp').addEventListener('click', () => {
    appsSearch.value = '';
    appsDialog.showModal();
    appsSearch.focus();
    void fetchLibrary();
  });
  appsDialog.addEventListener('close', () => { libraryRequest++; library = null; });
  byId('retryTvApps').addEventListener('click', fetchLibrary);
  appsSearch.addEventListener('input', () => { if (library) showLibrary(); });
  appsList.addEventListener('click', async event => {
    const action = event.target.closest('button[data-key]');
    if (!action || !library) return;
    const request = libraryRequest;
    const key = action.dataset.key;
    action.disabled = true;
    try {
      const data = await api('device/apps', 'PATCH', {
        key, deviceId: library.deviceId, selected: action.dataset.selected !== 'true'
      });
      if (request !== libraryRequest) return;
      library.pinned = data.pinned;
      library.hiddenApps = data.hiddenApps;
      showLibrary();
      if (appsList.contains(document.activeElement) || !action.isConnected && document.activeElement === document.body) {
        Array.from(appsList.querySelectorAll('button')).find(item => item.dataset.key === key)?.focus();
      }
    } catch (error) {
      if (request !== libraryRequest) return;
      action.disabled = false;
      byId('tvAppStatus').textContent = error.message;
    }
  });
  const previewCanvas = byId('previewCanvas');
  const previewCtx = previewCanvas?.getContext('2d', { alpha: false, desynchronized: true }) || null;
  let captureRequest = null;
  let captureFrameUrl = '';
  let captureOpener = null;
  let previewRequest = null;
  let previewFrameUrl = '';
  let previewTimer = null;
  let previewPaused = false;
  let frameFailures = 0;
  let frameCooldown = 0;
  let receivedAt = 0;
  let ageTimer;
  let screenWs = null;
  let screenWsReconnect = null;
  let currentBitmap = null;
  let prevBitmap = null;
  let blendRaf = 0;
  let blendStart = 0;
  let latestRawBlob = null;
  let latestRawExt = '.jpg';
  let decodeInFlight = false;
  let queuedPacket = null;
  const age = byId('previewAge');
  function updateAge() {
    const seconds = Math.floor((Date.now() - receivedAt) / 1000);
    age.hidden = !receivedAt || (!previewPaused && seconds < 4);
    if (!age.hidden) age.textContent = 'Recibida ' + (seconds < 1 ? 'ahora' : seconds < 60 ? 'hace ' + seconds + ' s' : 'hace ' + Math.floor(seconds / 60) + ' min');
  }
  const expand = byId('expandPreview');
  expand.hidden = !document.fullscreenEnabled;
  expand.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement === preview) await document.exitFullscreen();
      else await preview.requestFullscreen();
    } catch { notice('previewStatus', 'El navegador no pudo ampliar la vista.', true); }
  });
  document.addEventListener('fullscreenchange', () => {
    expand.textContent = document.fullscreenElement === preview ? 'Reducir' : 'Ampliar';
  });
  const sourceVideo = byId('sourceVideo');
  const shareSource = byId('shareSource');
  const pauseView = byId('pausePreview');
  let touchControlsTimer;

  function setPreviewPaused(paused) {
    previewPaused = paused;
    preview.toggleAttribute('data-paused', paused);
    const label = paused ? 'Volver al directo' : 'Congelar vista';
    pauseView.setAttribute('aria-label', label);
    pauseView.title = label;
    pauseView.querySelector('use').setAttribute('href', paused ? '#ph-play-fill' : '#ph-pause-fill');
    pauseView.disabled = !paused && !currentBitmap && !previewFrameUrl && !sourceVideo.srcObject;
    updateAge();
  }

  function showTouchControls() {
    clearTimeout(touchControlsTimer);
    preview.setAttribute('data-show-controls', '');
    touchControlsTimer = setTimeout(() => preview.removeAttribute('data-show-controls'), 3500);
  }

  preview.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    showTouchControls();
  }, true);
  let sourceVersion = 0;
  let choosingSource = false;
  let frameCounter;
  shareSource.hidden = !localCapture || !navigator.mediaDevices?.getDisplayMedia;

  function releaseSource() {
    sourceVersion++;
    choosingSource = false;
    shareSource.disabled = false;
    if (frameCounter !== undefined) sourceVideo.cancelVideoFrameCallback?.(frameCounter);
    for (const track of sourceVideo.srcObject?.getTracks() || []) track.stop();
    sourceVideo.srcObject = null;
    sourceVideo.hidden = true;
    shareSource.textContent = 'Fuente del PC';
    preview.setAttribute('aria-label', 'Pantalla del TV');
  }

  shareSource.addEventListener('click', async () => {
    if (sourceVideo.srcObject) {
      releaseSource();
      setPreview(true);
      return;
    }
    const version = ++sourceVersion;
    choosingSource = true;
    syncPreview();
    shareSource.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false });
      if (version !== sourceVersion) { stream.getTracks().forEach(track => track.stop()); return; }
      clearPreviewFrame();
      byId('previewEmpty').hidden = true;
      sourceVideo.srcObject = stream;
      sourceVideo.hidden = false;
      setPreviewPaused(false);
      shareSource.textContent = 'Volver al TV';
      preview.setAttribute('aria-label', 'Fuente del PC');
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        if (version === sourceVersion) { releaseSource(); setPreview(true); }
      });
      await sourceVideo.play();
      if (version !== sourceVersion) return;
      notice('previewStatus', 'Video en directo');
      let lastTime, lastCount;
      function count(time, frame) {
        if (version !== sourceVersion) return;
        if (lastTime === undefined || time - lastTime >= 1500) {
          if (lastTime !== undefined) notice('previewStatus', Math.round((frame.presentedFrames-lastCount)*1000/(time-lastTime)) + ' fps');
          lastTime = time;
          lastCount = frame.presentedFrames;
        }
        frameCounter = sourceVideo.requestVideoFrameCallback(count);
      }
      frameCounter = sourceVideo.requestVideoFrameCallback?.(count);
    } catch {
      if (version === sourceVersion) { releaseSource(); setPreview(true); }
    } finally {
      if (version === sourceVersion) { choosingSource = false; shareSource.disabled = false; }
    }
  });

  async function readFrame(signal, runId) {
    const route = runId ? '/api/schedules/history/' + runId + '/capture' : '/api/device/capture';
    const options = runId ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    };
    const response = await fetch(window.rohoDeviceUrl(route), { ...options, cache: 'no-store', signal });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw Object.assign(new Error(result.error || 'Roho no pudo tomar la captura.'), { status: response.status });
    }
    const blob = await response.blob();
    if (!['image/jpeg', 'image/png'].includes(blob.type)) throw new Error('El TV devolvió una imagen ilegible.');
    const url = URL.createObjectURL(blob);
    try {
      const decoded = new Image();
      decoded.src = url;
      await decoded.decode();
      signal.throwIfAborted();
      return { url, extension: blob.type === 'image/png' ? '.png' : '.jpg' };
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  }

  function setFrameDownload(link, frame) {
    const stamp = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium' })
      .format(Date.now()).replace(' ', 'T').replaceAll(':', '-');
    link.href = frame.url;
    link.download = 'captura-tv-' + stamp + frame.extension;
    link.hidden = false;
  }

  async function takeCapture(runId) {
    if (!localCapture || captureRequest) return;
    const request = new AbortController();
    const take = byId('takeCapture');
    captureRequest = request;
    take.disabled = true;
    take.setAttribute('aria-busy', 'true');
    notice('captureNotice', runId ? 'Abriendo captura…' : 'Tomando captura…');
    try {
      const frame = await readFrame(request.signal, runId);
      if (captureFrameUrl) URL.revokeObjectURL(captureFrameUrl);
      captureFrameUrl = frame.url;
      byId('capturedFrame').src = captureFrameUrl;
      byId('capturePreview').hidden = false;
      setFrameDownload(byId('downloadCapture'), frame);
      take.textContent = 'Tomar otra captura';
      notice('captureNotice', 'Captura lista.');
    } catch (error) {
      if (!request.signal.aborted) notice('captureNotice', error.message || 'Se perdió la conexión con el TV.', true);
    } finally {
      if (captureRequest === request) {
        captureRequest = null;
        take.disabled = false;
        take.removeAttribute('aria-busy');
      }
    }
  }

  function openCapture(opener, runId) {
    captureOpener = opener;
    byId('captureTitle').textContent = runId ? 'Captura del paso que falló' : 'Captura del TV';
    byId('takeCapture').hidden = Boolean(runId);
    captureDialog.showModal();
    syncPreview();
    byId('closeCapture').focus();
    void takeCapture(runId);
  }

  for (const id of ['captureFromMenu', 'captureFromTv']) {
    const trigger = byId(id);
    trigger.hidden = !localCapture;
    trigger.addEventListener('click', () => openCapture(id === 'captureFromMenu' ? byId('btnUtilities') : trigger));
  }
  byId('closeCapture').addEventListener('click', () => captureDialog.close());
  byId('takeCapture').addEventListener('click', () => void takeCapture());
  captureDialog.addEventListener('close', () => {
    captureRequest?.abort();
    captureRequest = null;
    if (captureFrameUrl) URL.revokeObjectURL(captureFrameUrl);
    captureFrameUrl = '';
    byId('capturedFrame').removeAttribute('src');
    byId('capturePreview').hidden = true;
    byId('downloadCapture').removeAttribute('href');
    byId('downloadCapture').hidden = true;
    byId('takeCapture').disabled = false;
    byId('takeCapture').removeAttribute('aria-busy');
    byId('takeCapture').textContent = 'Tomar captura';
    notice('captureNotice', '');
    captureOpener?.focus();
    syncPreview();
  });

  function canPreview() {
    return remoteState?.capabilities?.preview !== false && !choosingSource && !sourceVideo.srcObject && !preview.hidden && !previewPaused && page === 'control' && !document.hidden &&
      !captureDialog.open && !byId('settingsDialog').open && remoteState?.connected &&
      !['off', 'standby', 'screen_off'].includes(remoteState.powerState);
  }

  function clearPreviewFrame() {
    receivedAt = 0;
    clearInterval(ageTimer);
    ageTimer = null;
    age.hidden = true;
    cancelAnimationFrame(blendRaf);
    blendRaf = 0;
    if (prevBitmap) { prevBitmap.close?.(); prevBitmap = null; }
    if (currentBitmap) { currentBitmap.close?.(); currentBitmap = null; }
    latestRawBlob = null;
    queuedPacket = null;
    if (previewFrameUrl) URL.revokeObjectURL(previewFrameUrl);
    previewFrameUrl = '';
    pauseView.disabled = !previewPaused && !sourceVideo.srcObject;
    if (previewCanvas) previewCanvas.hidden = true;
    byId('previewFrame').removeAttribute('src');
    byId('previewFrame').hidden = true;
    byId('previewEmpty').hidden = false;
    byId('downloadPreview').removeAttribute('href');
    byId('downloadPreview').hidden = true;
  }

  function refreshDownloadHref() {
    if (!latestRawBlob) return;
    if (previewFrameUrl) URL.revokeObjectURL(previewFrameUrl);
    previewFrameUrl = URL.createObjectURL(latestRawBlob);
    setFrameDownload(byId('downloadPreview'), { url: previewFrameUrl, extension: latestRawExt });
  }
  byId('downloadPreview').addEventListener('pointerenter', refreshDownloadHref);
  byId('downloadPreview').addEventListener('focus', refreshDownloadHref);

  function paintBitmapToCanvas(nextBmp) {
    if (!previewCanvas || !previewCtx) return;
    if (previewCanvas.width !== nextBmp.width || previewCanvas.height !== nextBmp.height) {
      previewCanvas.width = nextBmp.width;
      previewCanvas.height = nextBmp.height;
    }
    cancelAnimationFrame(blendRaf);
    if (prevBitmap) { prevBitmap.close?.(); prevBitmap = null; }

    const recentInput = (performance.now() - (window.__lastRemoteInputAt || 0)) < 450;
    if (!currentBitmap || recentInput || !animateTaps.matches) {
      if (currentBitmap) currentBitmap.close?.();
      currentBitmap = nextBmp;
      previewCtx.globalAlpha = 1;
      previewCtx.drawImage(currentBitmap, 0, 0);
    } else {
      prevBitmap = currentBitmap;
      currentBitmap = nextBmp;
      blendStart = performance.now();
      const BLEND_MS = 42;
      const stepBlend = (now) => {
        const t = Math.min(1, (now - blendStart) / BLEND_MS);
        previewCtx.globalAlpha = 1;
        if (prevBitmap) previewCtx.drawImage(prevBitmap, 0, 0);
        previewCtx.globalAlpha = t;
        previewCtx.drawImage(currentBitmap, 0, 0);
        previewCtx.globalAlpha = 1;
        if (t < 1) {
          blendRaf = requestAnimationFrame(stepBlend);
        } else if (prevBitmap) {
          prevBitmap.close?.();
          prevBitmap = null;
        }
      };
      blendRaf = requestAnimationFrame(stepBlend);
    }
    previewCanvas.hidden = false;
    byId('previewFrame').hidden = true;
    byId('previewEmpty').hidden = true;
  }

  async function processStreamPacket(buf) {
    if (!canPreview()) return;
    const bytes = new Uint8Array(buf);
    if (bytes.length === 1 && bytes[0] === 0) {
      if (currentBitmap || previewFrameUrl) {
        receivedAt = Date.now();
        age.dateTime = new Date(receivedAt).toISOString();
        updateAge();
        notice('previewStatus', 'Live');
      }
      return;
    }
    if (bytes.length < 34) return;
    const isPng = bytes[0] === 2;
    const mime = isPng ? 'image/png' : 'image/jpeg';
    const blob = new Blob([bytes.subarray(1)], { type: mime });
    latestRawBlob = blob;
    latestRawExt = isPng ? '.png' : '.jpg';

    if (typeof createImageBitmap === 'function' && previewCanvas && previewCtx) {
      const bmp = await createImageBitmap(blob);
      if (!canPreview()) { bmp.close?.(); return; }
      paintBitmapToCanvas(bmp);
    } else {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      if (previewFrameUrl) URL.revokeObjectURL(previewFrameUrl);
      previewFrameUrl = url;
      byId('previewFrame').src = url;
      byId('previewFrame').hidden = false;
      byId('previewEmpty').hidden = true;
    }

    if (pauseView.disabled) pauseView.disabled = false;
    receivedAt = Date.now();
    age.dateTime = new Date(receivedAt).toISOString();
    updateAge();
    ageTimer ??= setInterval(updateAge, 1000);
    if (byId('downloadPreview').hidden) refreshDownloadHref();
    notice('previewStatus', 'Live');
    frameFailures = 0;
  }

  async function drainQueuedPackets() {
    if (decodeInFlight) return;
    decodeInFlight = true;
    try {
      while (queuedPacket && canPreview()) {
        const pkt = queuedPacket;
        queuedPacket = null;
        await processStreamPacket(pkt).catch(() => {});
      }
    } finally {
      decodeInFlight = false;
    }
  }

  function closeScreenSocket() {
    clearTimeout(screenWsReconnect);
    screenWsReconnect = null;
    queuedPacket = null;
    if (screenWs) {
      const sock = screenWs;
      screenWs = null;
      sock.onmessage = null;
      sock.onclose = null;
      try { sock.close(); } catch {}
    }
  }

  function openScreenSocket() {
    if (!canPreview()) return;
    if (screenWs && (screenWs.readyState === WebSocket.OPEN || screenWs.readyState === WebSocket.CONNECTING)) {
      if (screenWs.readyState === WebSocket.OPEN) screenWs.send('resume');
      return;
    }
    clearTimeout(screenWsReconnect);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const sock = new WebSocket(window.rohoDeviceUrl(proto + '//' + location.host + '/ws/screen'));
    sock.binaryType = 'arraybuffer';
    screenWs = sock;

    if (!currentBitmap && !previewFrameUrl) {
      byId('previewEmpty').textContent = 'Esperando la imagen del TV…';
      notice('previewStatus', 'Actualizando');
    }

    sock.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.t === 'error') {
            if ([403, 409].includes(msg.status) && canPreview()) {
              setPreviewPaused(true);
            }
            notice('previewStatus', msg.message || 'Imagen no disponible', true);
          }
        } catch {}
        return;
      }
      queuedPacket = ev.data;
      void drainQueuedPackets();
    };

    sock.onclose = () => {
      if (screenWs === sock) screenWs = null;
      if (canPreview()) {
        screenWsReconnect = setTimeout(() => {
          if (canPreview()) openScreenSocket();
        }, 350);
      }
    };
  }

  function syncPreview() {
    clearTimeout(previewTimer);
    if (canPreview()) {
      openScreenSocket();
      return;
    }
    previewRequest?.abort();
    previewRequest = null;
    if (previewPaused && screenWs?.readyState === WebSocket.OPEN) {
      screenWs.send('pause');
      return;
    }
    closeScreenSocket();
    if (sourceVideo.srcObject || choosingSource) return;
    if (preview.hidden || previewPaused || document.hidden || captureDialog.open || byId('settingsDialog').open) return;
    clearPreviewFrame();
    byId('previewEmpty').textContent = !remoteState?.deviceId ? 'Vincula el televisor en Mi TV.'
      : remoteState.powerState === 'screen_off' ? 'La pantalla está en modo audio.'
        : 'Enciende el televisor para ver la pantalla.';
    notice('previewStatus', 'Esperando al TV');
  }

  async function refreshPreview() {
    if (!canPreview() || previewRequest) return;
    const request = new AbortController();
    previewRequest = request;
    if (!previewFrameUrl) {
      byId('previewEmpty').textContent = 'Esperando la imagen del TV…';
      notice('previewStatus', 'Actualizando');
    }
    let delay = 4000;
    try {
      const frame = await readFrame(request.signal);
      if (previewFrameUrl) URL.revokeObjectURL(previewFrameUrl);
      previewFrameUrl = frame.url;
      if (pauseView.disabled) pauseView.disabled = false;
      receivedAt = Date.now();
      age.dateTime = new Date(receivedAt).toISOString();
      updateAge();
      ageTimer ??= setInterval(updateAge, 1000);
      byId('previewFrame').src = frame.url;
      byId('previewFrame').hidden = false;
      byId('previewEmpty').hidden = true;
      setFrameDownload(byId('downloadPreview'), frame);
      notice('previewStatus', 'Live');
      frameFailures = 0;
      delay = frameCooldown;
      frameCooldown = Math.floor(frameCooldown * 0.85);
    } catch (error) {
      if (request.signal.aborted) return;
      if ([403, 409].includes(error.status) && canPreview()) {
        setPreviewPaused(true);
      }
      if (!previewFrameUrl) byId('previewEmpty').textContent = 'Imagen no disponible';
      if (!previewPaused) {
        frameFailures++;
        delay = Math.min(4000, 300 * 2 ** Math.min(frameFailures - 1, 4));
        frameCooldown = 180;
      }
      const transient = !previewPaused && frameFailures <= 2;
      notice('previewStatus', transient ? 'Reintentando la imagen…' : error.message || 'Se perdió la conexión con Roho.', !transient);
    } finally {
      if (previewRequest === request) {
        previewRequest = null;
        if (canPreview()) previewTimer = setTimeout(refreshPreview, delay);
      }
    }
  }

  function setPreview(open) {
    if (!open && document.fullscreenElement === preview) void document.exitFullscreen().catch(() => {});
    if (!open) releaseSource();
    const toggle = byId('togglePreview');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.lastElementChild.textContent = open ? 'Ocultar pantalla' : 'Ver pantalla';
    preview.hidden = !open;
    const nextButton = open ? expand : byId('settingsFromMenu');
    if (recordRoutine.nextElementSibling !== nextButton) {
      nextButton.before(recordRoutine);
      recordRoutine.classList.toggle('nav-menu-action', !open);
    }
    frameFailures = 0;
    frameCooldown = 0;
    setPreviewPaused(false);
    clearTimeout(touchControlsTimer);
    preview.removeAttribute('data-show-controls');
    notice('previewStatus', '');
    if (!open) {
      clearPreviewFrame();
      const calBar = byId('previewCalBar');
      if (calBar) calBar.hidden = true;
      byId('calibratePreview')?.classList.remove('active');
    }
    syncPreview();
  }

  byId('togglePreview').addEventListener('click', () => {
    setPreview(preview.hidden);
    if (!preview.hidden) {
      preview.focus({ preventScroll: true });
      preview.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (matchMedia('(hover: none)').matches) showTouchControls();
    }
  });
  byId('closePreview').addEventListener('click', async () => {
    if (document.fullscreenElement === preview) await document.exitFullscreen().catch(() => {});
    setPreview(false);
    byId('togglePreview').focus();
  });
  pauseView.addEventListener('click', () => {
    setPreviewPaused(!previewPaused);
    notice('previewStatus', previewPaused ? 'Vista en pausa' : 'Actualizando');
    if (sourceVideo.srcObject) {
      if (previewPaused) sourceVideo.pause();
      else void sourceVideo.play().catch(() => {});
      return;
    }
    syncPreview();
  });
  preview.addEventListener('keydown', event => {
    if (event.key === ' ' && event.target === preview) {
      event.preventDefault();
      if (!event.repeat) pauseView.click();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      if (!document.fullscreenElement) byId('closePreview').click();
    }
  });
  document.addEventListener('visibilitychange', syncPreview);

  const settings = byId('settingsDialog');
  const controlSounds = byId('controlSounds');
  let settingsOpener;
  let audio;
  let audioUnlock;
  let lastSound = -Infinity;
  try { controlSounds.checked = localStorage.getItem('controller-sounds') !== 'off'; } catch {}

  const appTones = {
    youtube: [530, 770], netflix: [440, 315], spotify: [390, 640], disney: [585, 810],
    max: [465, 590], prime: [575, 460], livetv: [395, 510], hdmi1: [345, 470],
    hdmi2: [475, 380], appletv: [500, 675], browser: [530, 640], settings: [460, 550]
  };
  const keyTones = {
    UP: [355, 270], DOWN: [298, 220], LEFT: [322, 245], RIGHT: [338, 255],
    ENTER: [465, 625], BACK: [470, 350], HOME: [415, 550], play: [490, 635], pause: [480, 390]
  };
  const logoAnimations = new WeakMap();
  const animateTaps = matchMedia('(prefers-reduced-motion: no-preference)');

  function prepareAudio() {
    if (!controlSounds.checked) return null;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return null;
    try {
      audio ||= new AudioContext({ latencyHint: 'interactive' });
      if (audio.state === 'running') return audio;
      audioUnlock ||= audio.resume().catch(() => null).finally(() => { audioUnlock = null; });
      return audio;
    } catch { return null; }
  }

  function synthesizeTap(context, tone, app, pad, spacing) {
    if (!context || context.state !== 'running' || !controlSounds.checked) return;
    const [start, peak] = tone;
    const at = context.currentTime + 0.002;
    const duration = pad ? 0.043 : app ? 0.12 : 0.085;
    const level = pad ? (spacing < 220 ? 0.018 : 0.03) : app ? 0.065 : 0.045;
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.frequency.setValueAtTime(start, at);
    oscillator.frequency.exponentialRampToValueAtTime(peak, at + duration * 0.45);
    oscillator.frequency.exponentialRampToValueAtTime(peak * 0.84, at + duration);
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(level, at + (pad ? 0.004 : 0.01));
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    oscillator.connect(envelope);
    envelope.connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + duration);
    oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
  }

  document.addEventListener('pointerdown', prepareAudio, { capture: true, passive: true });
  document.addEventListener('keydown', prepareAudio, { capture: true });

  function playTap(tone, app = false, pad = false) {
    const now = performance.now();
    const spacing = now - lastSound;
    if (!controlSounds.checked || spacing < 55) return;
    lastSound = now;
    const context = prepareAudio();
    if (!context) return;
    if (context.state === 'running') synthesizeTap(context, tone, app, pad, spacing);
    else void (audioUnlock || context.resume()).then(() => synthesizeTap(context, tone, app, pad, spacing)).catch(() => {});
  }

  document.addEventListener('controller:feedback', ({ detail: control }) => {
    const { app, btn, media, volstep } = control.dataset;
    const tone = appTones[app] || keyTones[btn || media] ||
      (volstep === '1' ? [400, 520] : volstep === '-1' ? [455, 355] : [390, 485]);
    playTap(tone, Boolean(app), control.classList.contains('dpad-sector'));
    const logo = app && control.classList.contains('app-tile') && control.querySelector('img, .ph');
    if (logo && animateTaps.matches) {
      logoAnimations.get(logo)?.cancel();
      const motion = logo.animate([
        { scale: '1' }, { scale: '.90', offset: 0.3 }, { scale: '1.035', offset: 0.68 }, { scale: '1' }
      ], { duration: 230, easing: 'ease-out' });
      logoAnimations.set(logo, motion);
    }
  });

  for (const id of ['settingsFromRail', 'settingsFromMenu']) {
    byId(id).addEventListener('click', () => {
      settingsOpener = id === 'settingsFromMenu' ? byId('btnUtilities') : byId(id);
      settings.showModal();
      syncPreview();
      controlSounds.focus();
    });
  }
  settings.addEventListener('close', () => {
    settingsOpener?.focus();
    syncPreview();
  });
  controlSounds.addEventListener('change', () => {
    try { localStorage.setItem('controller-sounds', controlSounds.checked ? 'on' : 'off'); } catch {}
    if (controlSounds.checked) playTap(keyTones.ENTER);
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'controller-sounds') controlSounds.checked = event.newValue !== 'off';
  });

  let deviceData = null;
  let deviceFetch = null;
  let deviceLoadError = false;
  let showingSetup = false;
  let discovering = false;
  let pairingRequest = false;
  let seenPairing = '';
  let foundDevices = [];
  let checkedDevice = '';
  let checkingDevice = false;
  const deviceChecks = new Map();
  const discoverLabel = byId('discoverDevice').lastChild;

  function pairingIsActive() {
    return pairingRequest || ['identifying', 'connecting', 'confirm', 'code', 'checking'].includes(deviceData?.pairing?.phase);
  }

  function deviceLink(id, route = 'mi-tv') {
    const url = new URL(location.href);
    url.searchParams.set('device', id);
    url.hash = route;
    return url.href;
  }
  function renderDeviceLibrary(data) {
    const list = byId('deviceLibrary');
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.deviceChoice : null;
    list.replaceChildren(...(data.devices || []).map(device => {
      const row = node('li', 'device-choice');
      const selected = device.id === data.device?.id;
      row.toggleAttribute('data-selected', selected);
      const link = node('a', 'device-choice-link');
      link.href = deviceLink(device.id);
      link.dataset.deviceChoice = device.id;
      if (selected) link.setAttribute('aria-current', 'true');
      const identity = node('div', 'device-choice-identity');
      identity.append(node('strong', '', device.name), node('span', '', device.platform || 'LG webOS'));
      const status = node('span', 'device-choice-status', selected ? 'En esta pestaña' : device.connected ? 'Disponible' : 'Guardado');
      link.append(icon('television-simple'), identity, status);
      row.append(link);
      return row;
    }));
    if (focused) list.querySelector('[data-device-choice="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
  }
  function renderDeviceChecks() {
    const device = deviceData?.device;
    const checks = deviceChecks.get(device?.id) || [];
    byId('deviceChecks').replaceChildren(...checks.map(check => {
      const row = node('li');
      row.dataset.state = check.status;
      const text = node('div');
      text.append(node('strong', '', check.label), node('small', '', check.detail));
      row.append(text, node('span', 'check-label', check.status === 'ready' ? 'Disponible' : check.status === 'unsupported' ? 'No compatible' : 'Por comprobar'));
      return row;
    }));
    byId('checkDevice').disabled = checkingDevice;
    byId('checkDevice').textContent = checkingDevice ? 'Comprobando…' : 'Comprobar funciones';
  }
  async function checkDevice() {
    if (checkingDevice || !deviceData?.device) return;
    checkingDevice = true;
    renderDeviceChecks();
    const id = deviceData.device.id;
    try {
      const result = await api('device/check', 'POST', { deviceId: id });
      deviceChecks.set(id, result.checks);
      checkedDevice = id;
    } catch (error) { notice('deviceNotice', error.message, true); }
    finally { checkingDevice = false; renderDeviceChecks(); }
  }
  byId('checkDevice').onclick = checkDevice;
  byId('renameDeviceForm').onsubmit = async event => {
    event.preventDefault();
    const submit = event.target.querySelector('button');
    submit.disabled = true;
    try { deviceData = await api('device/name', 'PATCH', { deviceId: deviceData.device.id, name: byId('renameDeviceName').value }); renderDevice(deviceData); notice('deviceNotice', 'Nombre guardado.'); }
    catch (error) { notice('deviceNotice', error.message, true); }
    finally { submit.disabled = false; }
  };
  byId('pairCodeForm').onsubmit = async event => {
    event.preventDefault();
    byId('submitPairCode').disabled = true;
    notice('pairCodeNotice', '');
    try {
      await api('device/pair/code', 'POST', { id: deviceData.pairing.id, code: byId('pairCode').value });
      byId('pairCode').value = '';
      await refreshDevice();
    } catch (error) { notice('pairCodeNotice', error.message, true); }
    finally { byId('submitPairCode').disabled = false; }
  };

  function renderDeviceResults() {
    const list = byId('discoveredDevices');
    list.replaceChildren(...foundDevices.map((candidate) => {
      const row = node('li');
      const identity = node('div');
      identity.append(node('strong', '', candidate.name), node('small', '', (candidate.provider === 'android' ? 'Android TV' : 'LG webOS') + ' · ' + candidate.ip));
      const connect = button('Vincular');
      const saved = deviceData?.devices?.some(item => item.ip === candidate.ip);
      connect.disabled = pairingIsActive() || saved;
      if (saved) connect.textContent = 'Guardado';
      connect.setAttribute('aria-label', 'Vincular ' + candidate.name + ' (' + candidate.ip + ')');
      connect.addEventListener('click', () => startPair(candidate.ip, candidate.name, candidate.provider));
      row.append(identity, connect);
      return row;
    }));
  }

  function renderDevice(data) {
    if (!data) return;
    const { device, connected, waking, pairing } = data;
    const pairingActive = pairingIsActive();
    const changedPair = pairing?.id && pairing.id !== seenPairing;
    const badge = byId('deviceBadge');
    if (pairing?.phase === 'done' && changedPair) {
      seenPairing = pairing.id;
      showingSetup = false;
      foundDevices = [];
      byId('pairDeviceForm').reset();
      byId('manualDevice').open = false;
      notice('deviceNotice', 'Dispositivo añadido. Selecciónalo arriba para abrir su control y comprobar sus funciones.');
      if (sessionStorage.getItem('roho-pairing') === pairing.id && pairing.deviceId) {
        sessionStorage.removeItem('roho-pairing');
        location.href = deviceLink(pairing.deviceId);
        return;
      }
    }
    byId('deviceLoading').hidden = true;
    byId('deviceCurrent').hidden = !device;
    byId('deviceActions').hidden = !device || showingSetup || pairingActive;
    byId('deviceSetup').hidden = Boolean(device && !showingSetup && !pairingActive);
    byId('closeDeviceSetup').hidden = !device || pairingActive;
    byId('pairingGuide').hidden = Boolean(device && !showingSetup && !pairingActive);
    byId('wakeGuide').hidden = !device;
    byId('deviceSubtitle').hidden = Boolean(device);
    byId('renameDeviceForm').hidden = !device || showingSetup || pairingActive;
    byId('deviceChecks').hidden = !device || showingSetup || pairingActive;
    byId('deviceCurrent').hidden = !device || showingSetup || pairingActive;
    byId('changeDevice').disabled = pairingActive;
    byId('deviceCardTitle').textContent = showingSetup || pairingActive || !device ? 'Nueva conexión' : 'Este control';
    byId('wakeGuide').hidden = !device || showingSetup || pairingActive;
    renderDeviceLibrary(data);
    renderDeviceChecks();

    badge.hidden = !device || showingSetup || pairingActive;
    if (device) {
      byId('deviceName').textContent = device.name;
      const status = waking ? 'Encendiendo' : connected ? 'Conectado' : 'Vinculado';
      badge.textContent = status;
      badge.dataset.state = waking ? 'running' : connected ? 'active' : 'idle';
      byId('deviceConnection').textContent = (device.platform || 'LG webOS') + ' · ' + device.ip + (connected ? '' : ' · En reposo o fuera de línea');
      if (document.activeElement !== byId('renameDeviceName')) byId('renameDeviceName').value = device.name;
      byId('macDetails').hidden = device.provider === 'android';
      byId('wakeGuideHelp').textContent = device.provider === 'android' ? 'El dispositivo debe mantener su conexión de red en reposo. Si está desconectado, enciéndelo con su control físico.' : 'En el LG, activa Encender mediante Wi-Fi en los ajustes de conexión. Deja el TV enchufado.';
      byId('wakeGuideStatus').textContent = device.provider === 'android' ? 'Iniciar Roho no enciende el televisor.' : device.canWake ? 'Dirección de encendido guardada.'
        : 'Falta la dirección del TV para poder encenderlo desde aquí.';
      if (!showingSetup && !pairingActive && checkedDevice !== device.id) void checkDevice();
    }

    byId('discoverDevice').disabled = discovering || pairingActive;
    discoverLabel.textContent = discovering ? 'Buscando…' : 'Buscar dispositivos';
    byId('pairManualDevice').disabled = pairingActive;
    byId('cancelPairing').hidden = !pairingActive || !pairing?.id;
    const codeVisible = pairing?.phase === 'code';
    byId('manualDevice').hidden = pairingActive;
    byId('discoveredDevices').hidden = pairingActive;
    byId('deviceSetup').querySelector('.product-actions').hidden = pairingActive;
    const justOpenedCode = codeVisible && byId('pairCodeForm').hidden;
    byId('pairCodeForm').hidden = !codeVisible;
    if (justOpenedCode) byId('pairCode').focus();
    const pairMessage = pairingRequest || pairing?.phase === 'identifying' ? 'Identificando el sistema del dispositivo…'
      : pairing?.phase === 'connecting' ? 'Conectando con el dispositivo…'
      : pairing?.phase === 'confirm' ? 'Mira el aviso en la pantalla del TV y elige Permitir.'
      : codeVisible ? 'Escribe los seis caracteres que aparecen en la pantalla del TV.'
      : pairing?.phase === 'checking' ? 'Confirmando la vinculación y preparando el control…'
      : pairing?.phase === 'error' && (showingSetup || !device) ? pairing.message : '';
    const pairNotice = byId('pairNotice');
    pairNotice.hidden = !pairMessage;
    pairNotice.dataset.tone = pairing?.phase === 'error' && !pairingRequest ? 'error' : 'info';
    byId('pairMessage').textContent = pairMessage;
    renderDeviceResults();
  }

  async function refreshDevice() {
    if (!deviceFetch) {
      deviceFetch = api('device').then((data) => {
        const changed = JSON.stringify(deviceData) !== JSON.stringify(data);
        deviceData = data;
        if (deviceLoadError) {
          deviceLoadError = false;
          notice('deviceNotice', '');
        }
        if (changed) renderDevice(data);
        return data;
      }).catch((error) => {
        byId('deviceLoading').hidden = true;
        if (page === 'mi-tv') {
          deviceLoadError = true;
          notice('deviceNotice', error.message, true);
        }
        return null;
      }).finally(() => { deviceFetch = null; });
    }
    return deviceFetch;
  }

  async function startPair(ip, name, provider = 'auto') {
    if (pairingIsActive()) return;
    pairingRequest = true;
    notice('deviceNotice', '');
    notice('pairCodeNotice', '');
    renderDevice(deviceData);
    try {
      const pairing = await api('device/pair', 'POST', { ip, name, provider });
      sessionStorage.setItem('roho-pairing', pairing.id);
      deviceData = { ...deviceData, pairing };
    } catch (error) {
      notice('deviceNotice', error.message, true);
    } finally {
      pairingRequest = false;
      renderDevice(deviceData);
      void refreshDevice();
    }
  }

  byId('discoverDevice').addEventListener('click', async () => {
    if (!deviceData || discovering) return;
    discovering = true;
    foundDevices = [];
    notice('deviceNotice', '');
    renderDevice(deviceData);
    try {
      ({ devices: foundDevices } = await api('device/discover', 'POST'));
      if (!foundDevices.length) {
        notice('deviceNotice', 'No encontramos dispositivos compatibles. Puedes conectar con su dirección IP.');
      }
    } catch (error) {
      notice('deviceNotice', error.message, true);
    } finally {
      discovering = false;
      renderDevice(deviceData);
    }
  });

  byId('changeDevice').addEventListener('click', () => {
    showingSetup = true;
    notice('deviceNotice', '');
    renderDevice(deviceData);
    byId('discoverDevice').focus();
  });

  byId('closeDeviceSetup').addEventListener('click', () => {
    showingSetup = false;
    foundDevices = [];
    byId('manualDevice').open = false;
    notice('deviceNotice', '');
    renderDevice(deviceData);
    byId('changeDevice').focus();
  });

  byId('pairDeviceForm').addEventListener('submit', (event) => {
    event.preventDefault();
    void startPair(byId('manualDeviceIp').value, byId('manualDeviceName').value, byId('manualDeviceProvider').value);
  });

  byId('cancelPairing').addEventListener('click', async () => {
    const id = deviceData?.pairing?.id;
    if (!id) return;
    try {
      deviceData = await api('device/pair', 'DELETE', { id });
      renderDevice(deviceData);
      notice('deviceNotice', 'Vinculación cancelada.');
    } catch (error) { notice('deviceNotice', error.message, true); }
  });

  byId('deviceMacForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = byId('saveDeviceMac');
    submit.disabled = true;
    notice('macNotice', '');
    try {
      deviceData = await api('device', 'PATCH', { mac: byId('deviceMac').value });
      event.target.reset();
      renderDevice(deviceData);
      notice('macNotice', 'Dirección guardada.');
    } catch (error) { notice('macNotice', error.message, true); }
    finally { submit.disabled = false; }
  });

  const weekdays = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const stepNames = {
    power_on: 'Encender TV', youtube: 'Reproducir en YouTube', app: 'Abrir una aplicación',
    bluetooth_device: 'Conectar audífonos Bluetooth', wait_app: 'Esperar a una aplicación', remote_keys: 'Botones del control', media: 'Controlar reproducción',
    volume: 'Ajustar volumen', mute: 'Configurar silencio', screen: 'Cambiar modo de pantalla',
    notice: 'Mostrar aviso en TV', wait: 'Esperar', power_off: 'Apagar TV'
  };
  let scheduleData = null;
  let scheduleKey = '';
  let scheduleLoadError = false;
  let readVersion = 0;
  let showHistory = false;
  let activeRunId = '';
  let activeShortcutId = '';
  let startingShortcut = false;
  let draft = null;
  let changingSchedule = false;
  let recording = null;
  let pendingRecording = null;
  let openingRecording = false;

  const routinesDialog = byId('routinesDialog');
  const keyboardDialog = byId('keyboardDialog');
  const timerDialog = byId('timerDialog');
  let keyboardDevice = null;
  let keyboardBusy = false;
  let keyboardSession = 0;
  let timerData = null;
  let timerLoaded = false;
  let timerBusy = false;
  let timerReading = null;
  let serverClockOffset = 0;

  function renderRoutineLibrary() {
    if (!scheduleData) return;
    const list = byId('routineList');
    const routines = scheduleData.schedules.filter(item => (item.repeat === 'manual' || item.shortcut) && ownsSchedule(item));
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused?.dataset.shortcutId || focused?.dataset.editRoutine;
    list.replaceChildren(...routines.map(schedule => {
      const row = node('li');
      const launch = button('', 'quiet routine-launch');
      launch.append(icon('play-fill'), node('span', '', schedule.name));
      launch.dataset.shortcutId = schedule.id;
      launch.disabled = Boolean(scheduleData.running) || startingShortcut || Boolean(recording);
      const edit = button('Editar', 'row-action');
      edit.dataset.editRoutine = schedule.id;
      edit.setAttribute('aria-label', 'Editar ' + schedule.name);
      edit.disabled = Boolean(recording) || startingShortcut;
      row.append(launch, edit);
      return row;
    }));
    byId('routinesEmpty').hidden = Boolean(routines.length);
    byId('recordFromRoutines').disabled = recordRoutine.disabled || Boolean(scheduleData.running);
    byId('recordFromRoutines').textContent = recordRoutine.lastElementChild.textContent;
    if (focusKey) list.querySelector('[' + (focused.dataset.shortcutId ? 'data-shortcut-id' : 'data-edit-routine') + '="' + CSS.escape(focusKey) + '"]:not(:disabled)')?.focus();
  }

  function renderKeyboard() {
    const ready = remoteState?.deviceId === keyboardDevice && remoteState?.connected && remoteState.powerState === 'on';
    const canType = ready && remoteState.keyboardFocus === true && !recording;
    byId('keyboardStatus').textContent = recording ? 'Detén la grabación de la rutina antes de usar el teclado.'
      : !ready ? 'Enciende la pantalla de este TV para escribir.'
      : remoteState.keyboardFocus === true ? 'Campo de texto listo en el TV.'
      : 'Abre un campo de texto en el TV. Algunas apps usan un teclado propio que no admite escritura remota.';
    const input = byId('tvKeyboardText');
    input.type = remoteState?.keyboardHidden ? 'password' : 'text';
    input.disabled = keyboardBusy;
    byId('keyboardSend').disabled = keyboardBusy || !canType || !input.value.trim();
    byId('keyboardDelete').disabled = keyboardBusy || !canType;
    byId('keyboardEnter').disabled = keyboardBusy || !canType;
  }

  async function useKeyboard(action) {
    if (keyboardBusy) return;
    const input = byId('tvKeyboardText');
    const session = keyboardSession;
    const text = input.value;
    keyboardBusy = true;
    renderKeyboard();
    notice('keyboardNotice', '');
    try {
      await api('device/keyboard', 'POST', { deviceId: keyboardDevice, action, ...(action === 'insert' ? { text } : {}) });
      if (session !== keyboardSession) return;
      if (action === 'insert') input.value = '';
      notice('keyboardNotice', action === 'insert' ? 'Texto enviado al TV.' : action === 'delete' ? 'Carácter borrado.' : 'Aceptado en el TV.');
    } catch (error) { if (session === keyboardSession) notice('keyboardNotice', error.message, true); }
    finally {
      keyboardBusy = false;
      renderKeyboard();
      if (keyboardDialog.open && session === keyboardSession) input.focus();
    }
  }
  byId('tvKeyboardText').addEventListener('input', renderKeyboard);
  byId('tvKeyboardForm').addEventListener('submit', event => { event.preventDefault(); if (!byId('keyboardSend').disabled) void useKeyboard('insert'); });
  byId('keyboardDelete').onclick = () => useKeyboard('delete');
  byId('keyboardEnter').onclick = () => useKeyboard('enter');
  keyboardDialog.addEventListener('close', () => { keyboardSession++; byId('tvKeyboardText').value = ''; });

  function renderSleepTimer() {
    const timer = timerData?.timer;
    const active = timer?.status === 'active' || timer?.status === 'firing';
    const seconds = active ? Math.max(0, Math.ceil((timer.endsAt - Date.now() - serverClockOffset) / 1000)) : 0;
    const countdown = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    byId('timerCountdown').hidden = !active;
    byId('timerCountdown').textContent = seconds ? countdown : 'Apagando…';
    byId('timerSummary').textContent = !timerLoaded ? 'Consultando el temporizador…' : active ? 'El TV se apagará al terminar este tiempo.'
      : timer?.status === 'done' ? 'Temporizador completado. Se envió el apagado al TV.'
      : timer?.status === 'error' ? timer.error : '¿En cuánto tiempo apagamos el TV?';
    const ready = timerLoaded && timerData?.deviceId && remoteState?.deviceId === timerData.deviceId && remoteState.connected && !['off', 'standby'].includes(remoteState.powerState);
    for (const button of timerDialog.querySelectorAll('[data-sleep-minutes]')) button.disabled = timerBusy || !ready || timer?.status === 'firing';
    byId('cancelSleepTimer').hidden = !active;
    byId('cancelSleepTimer').disabled = timerBusy || !timerLoaded || timer?.status === 'firing';
    byId('railTimer').toggleAttribute('data-active', Boolean(active));
    byId('railTimerBadge').hidden = !active;
    byId('railTimerBadge').textContent = Math.max(1, Math.ceil(seconds / 60)) + 'm';
    byId('railTimer').title = active ? 'Temporizador · ' + countdown : 'Temporizador';
  }

  function acceptTimer(data) {
    timerData = data;
    serverClockOffset = data.serverNow - Date.now();
    timerLoaded = true;
    renderSleepTimer();
  }
  async function refreshTimer() {
    if (timerBusy) return;
    if (timerReading) return timerReading;
    timerReading = (async () => {
      try { acceptTimer(await api('device/sleep-timer')); }
      catch (error) { timerLoaded = false; if (timerDialog.open) notice('timerNotice', error.message, true); renderSleepTimer(); }
      finally { timerReading = null; }
    })();
    return timerReading;
  }
  async function changeTimer(minutes) {
    if (timerBusy || !timerLoaded) return;
    timerBusy = true;
    renderSleepTimer();
    notice('timerNotice', '');
    try {
      await timerReading;
      acceptTimer(await api('device/sleep-timer', minutes ? 'POST' : 'DELETE', {
        deviceId: timerData.deviceId, expectedId: timerData.timer?.id || null, ...(minutes ? { minutes } : {})
      }));
      notice('timerNotice', minutes ? 'Apagado en ' + minutes + ' minutos.' : 'Temporizador cancelado.');
    } catch (error) {
      timerLoaded = false;
      notice('timerNotice', error.message, true);
    } finally {
      timerBusy = false;
      renderSleepTimer();
      if (!timerLoaded) void refreshTimer();
    }
  }
  for (const button of timerDialog.querySelectorAll('[data-sleep-minutes]')) button.onclick = () => changeTimer(Number(button.dataset.sleepMinutes));
  byId('cancelSleepTimer').onclick = () => changeTimer(null);

  for (const trigger of document.querySelectorAll('[data-open-tool]')) trigger.addEventListener('click', () => {
    if (byId('popUtilities').classList.contains('open')) byId('btnUtilities').click();
    const type = trigger.dataset.openTool;
    const dialog = { routines: routinesDialog, keyboard: keyboardDialog, timer: timerDialog }[type];
    dialog.showModal();
    if (type === 'routines') {
      notice('routinesNotice', scheduleData ? '' : 'Consultando tus rutinas…');
      renderRoutineLibrary();
      void refreshSchedules().then(data => {
        if (!routinesDialog.open) return;
        if (data) { renderRoutineLibrary(); notice('routinesNotice', ''); }
        else notice('routinesNotice', 'No se pudieron cargar las rutinas. Comprueba la conexión y vuelve a abrirlas.', true);
      });
    } else if (type === 'keyboard') {
      keyboardDevice = remoteState?.deviceId || null;
      notice('keyboardNotice', '');
      renderKeyboard();
      byId('tvKeyboardText').focus();
    } else {
      notice('timerNotice', '');
      renderSleepTimer();
      void refreshTimer();
    }
  });
  byId('recordFromRoutines').onclick = () => {
    routinesDialog.close();
    if (page !== 'control') { history.pushState(null, '', '#control'); activatePage(false); }
    recordRoutine.click();
  };
  byId('manageRoutines').onclick = () => {
    routinesDialog.close();
    location.hash = 'programaciones';
  };

  function renderRecorder() {
    recordRoutine.dataset.mode = recording ? 'recording' : 'idle';
    recordRoutine.lastElementChild.textContent = recording ? 'Detener · ' + recording.steps.length + '/' + recording.limits.steps
      : pendingRecording ? 'Grabación detenida' : 'Grabar rutina';
    recordRoutine.disabled = openingRecording || (!recording && !pendingRecording && !scheduleData?.limits?.waitStepSeconds);
    byId('remoteConsole').toggleAttribute('data-recording', Boolean(recording));
    if (routinesDialog.open) renderRoutineLibrary();
  }

  function recordedStep(payload) {
    if (typeof payload === 'string') {
      if (/^V:\d{1,3}$/.test(payload)) return { type: 'volume', volume: Number(payload.slice(2)) };
      const key = payload === 'v:1' ? 'VOLUMEUP' : payload === 'v:-1' ? 'VOLUMEDOWN'
        : payload.startsWith('b:') ? payload.slice(2) : '';
      if (recording.keys.has(key)) return { type: 'remote_keys', key };
      return null;
    }
    switch (payload.t) {
      case 'app': return Object.hasOwn(scheduleData.apps, payload.id)
        ? { type: 'app', app: payload.id, waitForApp: true } : null;
      case 'power': {
        const isOn = remoteState?.connected && !['off', 'standby', 'screen_off'].includes(remoteState.powerState);
        return { type: payload.a === 'off' || !payload.a && isOn ? 'power_off' : 'power_on' };
      }
      case 'screen': return { type: 'screen', enabled: remoteState?.powerState === 'screen_off' };
      case 'media': return { type: 'media', action: payload.a };
      case 'mute': return { type: 'mute', enabled: payload.m };
      case 'toast': return { type: 'notice', message: payload.text };
      default: return null;
    }
  }

  function addRecordedAction(payload) {
    const step = recordedStep(payload);
    if (!step) {
      if (payload === 'c') notice('controlNotice', 'Para grabar la navegación, usa las flechas y OK.');
      if (payload?.t === 'laya') notice('controlNotice', 'Puedes añadir un paso de YouTube al editar la rutina.');
      return;
    }
    const { limits, steps } = recording;
    const at = performance.now();
    const elapsed = recording.lastAt === null ? 0 : at - recording.lastAt;
    const seconds = elapsed >= 1000 ? Math.round(elapsed / 1000) : 0;
    const previous = steps.at(-1);
    const keyStep = step.type === 'remote_keys';
    const volumeSlide = step.type === 'volume' && previous?.type === 'volume' && elapsed < 650;
    if (seconds + recording.waitSeconds > limits.waitTotalSeconds) {
      return finishRecording(true, 'Grabación detenida al alcanzar ' + limits.waitTotalSeconds + ' segundos de espera. La última acción quedó fuera.');
    }
    if (keyStep && recording.presses >= limits.presses) {
      return finishRecording(true, 'Grabación detenida al alcanzar ' + limits.presses + ' pulsaciones. La última acción quedó fuera.');
    }
    const lastButton = previous?.buttons?.at(-1);
    const canRepeat = lastButton && lastButton.key === step.key && lastButton.times < limits.repeats;
    const extendButtons = keyStep && !seconds && lastButton && (canRepeat || previous.buttons.length < limits.buttonRows);
    const wakeFirst = !steps.length && !['power_on', 'power_off'].includes(step.type);
    const added = Math.ceil(seconds / limits.waitStepSeconds) + Number(wakeFirst) + Number(!volumeSlide && !extendButtons);
    if (steps.length + added > limits.steps) {
      return finishRecording(true, 'La última acción superaba el límite de ' + limits.steps + ' pasos. La grabación se detuvo antes de incluirla.');
    }
    if (wakeFirst) steps.push({ type: 'power_on' });
    for (let remain = seconds; remain > 0; remain -= limits.waitStepSeconds) {
      steps.push({ type: 'wait', seconds: Math.min(remain, limits.waitStepSeconds) });
    }
    if (volumeSlide) {
      previous.volume = step.volume;
    } else if (extendButtons) {
      const presses = previous.buttons.reduce((total, button) => total + button.times, 0);
      const pace = Math.max(limits.intervalMin, Math.min(limits.intervalMax, elapsed));
      previous.intervalMs = Math.round((previous.intervalMs * (presses - 1) + pace) / presses);
      if (canRepeat) lastButton.times++;
      else previous.buttons.push({ key: step.key, times: 1 });
    } else if (keyStep) {
      steps.push({ type: 'remote_keys', intervalMs: limits.intervalDefault, buttons: [{ key: step.key, times: 1 }] });
    } else {
      steps.push(step);
    }
    recording.presses += Number(keyStep);
    recording.waitSeconds += seconds;
    recording.lastAt = at;
    renderRecorder();
    notice('controlNotice', 'Grabando · ' + steps.length + (steps.length === 1 ? ' paso' : ' pasos'));
  }

  function finishRecording(review, message = '') {
    if (!recording) return;
    if (recording.steps.length) {
      const appStep = recording.steps.filter(step => step.type === 'app').at(-1);
      const active = Object.entries(scheduleData.apps).find(([, label]) => label.toLowerCase() === remoteState?.appName?.toLowerCase());
      pendingRecording = { steps: recording.steps, deviceId: recording.deviceId, routineApp: appStep?.app || active?.[0] || 'general', endReason: message };
    }
    recording = null;
    delete window.recordControllerAction;
    renderRecorder();
    notice('controlNotice', message || (pendingRecording ? 'Grabación lista para revisar.'
      : 'Usa al menos un botón o abre una app para grabar una rutina.'));
    if (review && pendingRecording) chooseDestination();
  }

  const destination = byId('routineDestination');
  const routineIcons = {
    play: ['Reproducir', 'M6 4l13 8-13 8z'],
    pause: ['Pausa', 'M6 4h4v16H6zM14 4h4v16h-4z'],
    previous: ['Anterior', 'M20 5 9 12l11 7zM4 5v14'],
    next: ['Siguiente', 'M4 5l11 7-11 7zM20 5v14'],
    rewind: ['Retroceder', 'M21 5 12 12l9 7zM12 5 3 12l9 7z'],
    forward: ['Avanzar', 'M3 5l9 7-9 7zM12 5l9 7-9 7z'],
    stop: ['Detener', 'M5 5h14v14H5z'],
    repeat: ['Repetir', 'M3 11V9a3 3 0 0 1 3-3h14m-4-4 4 4-4 4M21 13v2a3 3 0 0 1-3 3H4m4-4-4 4 4 4'],
    mute: ['Silenciar', 'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6'],
    home: ['Inicio', 'M2 11l10-8 10 8M5 10v11h5v-7h4v7h5V10'],
    back: ['Volver', 'M9 4l-6 6 6 6M4 10h11a5 5 0 0 1 0 10h-3'],
    search: ['Buscar', 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6'],
    captions: ['Subtítulos', 'M3 5h18v14H3zM6 11h4m3 0h5M6 15h6m3 0h3'],
    like: ['Me gusta', 'M3 10h4v10H3zM7 11l5-8c2 0 3 2 2 5l-.5 2H20q2 0 1.5 2l-2 7q-.3 1-1.5 1H7'],
    skip: ['Omitir', 'M2 6l7 6-7 6zM10 6l7 6-7 6zM21 5v14'],
    profile: ['Perfil', 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 20c1-8 15-8 16 0'],
    music: ['Música', 'M9 18V6l11-2v12M9 8l11-2M9 18a3 2 0 1 1-6 0 3 2 0 1 1 6 0M20 16a3 2 0 1 1-6 0 3 2 0 1 1 6 0'],
    power: ['Encendido', 'M12 2v9M7 5a8 8 0 1 0 10 0'], volume: ['Volumen', 'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8']
  };
  function routineGlyph(key) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('routine-glyph');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', (routineIcons[key] || routineIcons.play)[1]);
    svg.append(path);
    return svg;
  }
  function routineInfo(item) {
    const name = item.name || '';
    const apps = scheduleData.apps;
    const suffix = name.match(/\s*\(([^()]+)\)$/);
    const legacy = suffix && Object.keys(apps).find(key => apps[key].toLowerCase() === suffix[1].toLowerCase());
    const app = item.routineApp || legacy || item.steps?.find(step => step.type === 'app')?.app || 'general';
    const label = legacy === app ? name.slice(0, suffix.index).trim() || name : name;
    const patterns = {
      previous: /anterior|previa/i, next: /siguiente/i, pause: /paus/i, stop: /detener|parar/i,
      rewind: /retroceder|rebobinar/i, forward: /avanzar|adelantar/i, repeat: /repetir/i,
      mute: /silenci/i, home: /inicio/i, back: /volver|atrás/i, search: /buscar/i,
      captions: /subt[ií]tulo/i, like: /me gusta|favorit/i, skip: /omitir|saltar/i,
      profile: /perfil/i, music: /music|música|canción/i, volume: /volumen/i, power: /encender|apagar/i
    };
    return { app, label, glyph: item.routineIcon || Object.keys(patterns).find(key => patterns[key].test(label)) || 'play' };
  }
  function routineMark(app) {
    const label = scheduleData.apps[app] || (app === 'general' ? 'General' : app);
    const mark = node('span', 'routine-mark');
    mark.title = label;
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', label);
    if (app === 'youtube' || app === 'spotify') mark.dataset.brand = app;
    else if (app === 'general') mark.append(icon('squares-four'));
    else mark.append(appBrand(remoteState?.pinnedApps?.find(a => a.key === app) || {key: app, label}));
    return mark;
  }
  function populateRoutineFields(prefix, item) {
    const info = routineInfo(item);
    const apps = new Map([['general', 'General'], ...Object.entries(scheduleData.apps)]);
    if (!apps.has(info.app)) apps.set(info.app, info.app);
    const select = byId(prefix + 'App');
    select.replaceChildren(...Array.from(apps, ([key, label]) => new Option(label, key)));
    select.value = info.app;
    const picker = byId(prefix + 'Icons');
    picker.dataset.icon = info.glyph;
    picker.replaceChildren(...Object.entries(routineIcons).map(([key, [label]]) => {
      const control = node('button');
      control.type = 'button';
      control.title = label;
      control.setAttribute('aria-label', label);
      control.setAttribute('aria-pressed', String(key === info.glyph));
      control.dataset.icon = key;
      control.append(routineGlyph(key));
      return control;
    }));
  }
  function updateRoutinePreview() {
    if (!pendingRecording) return;
    const key = node('span', 'hw-key sys-btn', byId('directRoutineName').value.trim() || 'Rutina');
    key.prepend(routineGlyph(byId('directRoutineIcons').dataset.icon));
    byId('directRoutinePreview').replaceChildren(routineMark(byId('directRoutineApp').value), key);
  }
  for (const prefix of ['directRoutine', 'scheduleRoutine']) {
    const picker = byId(prefix + 'Icons');
    picker.onclick = event => {
      const selected = event.target.closest('button');
      if (!selected) return;
      picker.dataset.icon = selected.dataset.icon;
      for (const control of picker.children) control.setAttribute('aria-pressed', String(control === selected));
      picker.dataset.manual = 'true';
      if (prefix === 'directRoutine') updateRoutinePreview();
    };
  }
  byId('directRoutineApp').onchange = updateRoutinePreview;
  byId('directRoutineName').oninput = () => {
    const picker = byId('directRoutineIcons');
    if (!picker.dataset.manual) {
      picker.dataset.icon = routineInfo({name: byId('directRoutineName').value}).glyph;
      for (const control of picker.children) control.setAttribute('aria-pressed', String(control.dataset.icon === picker.dataset.icon));
    }
    updateRoutinePreview();
  };
  function renderRecordingTest() {
    const draft = pendingRecording;
    if (!draft) return;
    const run = draft.testId && (scheduleData?.running?.id === draft.testId ? scheduleData.running
      : scheduleData?.history.find(entry => entry.id === draft.testId));
    if (run && run.status !== 'running') {
      draft.testId = '';
      draft.testFailed = run.status !== 'done';
      draft.testMessage = draft.testFailed ? 'Prueba interrumpida en el paso ' + (run.failedStep || run.completedSteps + 1) + '. ' + (run.error || '')
        : 'Prueba completada · ' + run.totalSteps + ' pasos.';
    }
    const busy = Boolean(draft.testing || draft.testId);
    byId('testRecording').disabled = openingRecording || busy || Boolean(scheduleData?.running) || draft.deviceId !== remoteState?.deviceId;
    byId('retryRecording').disabled = openingRecording || busy;
    const status = run?.status === 'running' ? 'Probando en el TV · Paso ' + Math.min(run.completedSteps + 1, run.totalSteps) + ' de ' + run.totalSteps
      : draft.testMessage || '';
    notice('recordingTestStatus', status, draft.testFailed);
  }
  byId('testRecording').onclick = async () => {
    const draft = pendingRecording;
    if (!draft || draft.testing || draft.testId) return;
    draft.testing = true;
    draft.testFailed = false;
    draft.testMessage = 'Iniciando prueba en el TV…';
    renderRecordingTest();
    try {
      const { run } = await api('schedules/preview', 'POST', { expectedDeviceId: draft.deviceId, steps: draft.steps });
      draft.testId = run.id;
      draft.testMessage = 'Prueba en curso en el TV.';
      await refreshSchedules();
    } catch (error) {
      draft.testFailed = true;
      draft.testMessage = error.message;
    } finally {
      draft.testing = false;
      renderRecordingTest();
    }
  };

  function chooseDestination() {
    if (!pendingRecording.formReady) {
      byId('directRoutineName').value = '';
      delete byId('directRoutineIcons').dataset.manual;
      populateRoutineFields('directRoutine', pendingRecording);
      pendingRecording.formReady = true;
    }
    updateRoutinePreview();
    notice('recordingEndReason', pendingRecording.endReason || '');
    renderRecordingTest();
    notice('directRoutineNotice', '');
    destination.showModal();
    byId('directRoutineName').focus();
  }
  byId('laterRecorded').onclick = () => destination.close();
  byId('discardRecording').onclick = () => {
    pendingRecording = null;
    destination.close();
    renderRecorder();
    notice('controlNotice', 'Grabación descartada.');
  };
  byId('retryRecording').onclick = () => {
    if (remoteState?.deviceId !== pendingRecording?.deviceId || scheduleData.running || draft) {
      return notice('directRoutineNotice', 'Vuelve al televisor de la grabación y termina cualquier rutina o edición en curso.', true);
    }
    pendingRecording = null;
    destination.close();
    startRecording();
  };
  byId('editRecorded').onclick = () => {
    Object.assign(pendingRecording, { name: byId('directRoutineName').value, routineApp: byId('directRoutineApp').value, routineIcon: byId('directRoutineIcons').dataset.icon });
    destination.close();
    void reviewRecording();
  };
  destination.addEventListener('cancel', event => { if (openingRecording) event.preventDefault(); });
  byId('directRoutineForm').onsubmit = async event => {
    event.preventDefault();
    if (!pendingRecording || openingRecording) return;
    openingRecording = true;
    const controls = [...event.target.querySelectorAll('button')];
    controls.forEach(button => { button.disabled = true; });
    try {
      await api('schedules', 'POST', { name: byId('directRoutineName').value, repeat: 'manual',
        expectedDeviceId: pendingRecording.deviceId, shortcut: true, steps: pendingRecording.steps,
        routineApp: byId('directRoutineApp').value, routineIcon: byId('directRoutineIcons').dataset.icon });
      pendingRecording = null;
      destination.close();
      event.target.reset();
      await refreshSchedules();
      notice('controlNotice', 'Rutina guardada', false, 2000);
    } catch (error) { notice('directRoutineNotice', error.message, true); }
    finally {
      openingRecording = false;
      controls.forEach(button => { button.disabled = false; });
      renderRecordingTest();
      renderRecorder();
    }
  };

  async function reviewRecording() {
    if (openingRecording || !pendingRecording) return;
    openingRecording = true;
    renderRecorder();
    try {
      if (!await refreshSchedules()) {
        notice('controlNotice', 'Se perdió la conexión. La grabación sigue aquí para que la revises.', true);
        return;
      }
      if (draft) {
        notice('controlNotice', 'Guarda o cierra la programación abierta antes de revisar la grabación.', true);
        return;
      }
      history.pushState(null, '', '#programaciones');
      activatePage(false);
      openEditor(null, false, pendingRecording);
      pendingRecording = null;
      notice('controlNotice', '');
    } finally {
      openingRecording = false;
      renderRecorder();
    }
  }

  recordRoutine.addEventListener('click', () => {
    if (byId('popUtilities').contains(recordRoutine)) {
      byId('btnUtilities').click();
      byId('btnUtilities').focus({ preventScroll: true });
    }
    if (recording) return finishRecording(true);
    if (pendingRecording) return chooseDestination();
    startRecording();
  });
  function startRecording() {
    if (!remoteState) return notice('controlNotice', 'Espera a que Roho se conecte.', true);
    if (!remoteState.deviceId) return notice('controlNotice', 'Vincula el televisor desde Mi TV para empezar.', true);
    if (draft) return notice('controlNotice', 'Guarda o cierra la programación que estás editando primero.', true);
    if (scheduleData.running) return notice('controlNotice', 'Espera a que termine la rutina en curso.', true);
    recording = {
      deviceId: remoteState.deviceId, limits: scheduleData.limits,
      keys: new Set(scheduleData.remoteButtons.map(([key]) => key)), steps: [],
      lastAt: null, presses: 0, waitSeconds: 0
    };
    window.recordControllerAction = addRecordedAction;
    renderRecorder();
    notice('controlNotice', 'Grabando. Usa el control y toca Detener al terminar.');
    if (document.fullscreenElement !== preview) byId('padModule').focus({ preventScroll: true });
  }

  document.addEventListener('controller:tv-state', ({ detail }) => {
    const current = detail || null;
    const previewChanged = !current || !remoteState || ['deviceId', 'connected', 'powerState']
      .some((key) => remoteState[key] !== current[key]);
    if (recording && current?.deviceId !== recording.deviceId) {
      finishRecording(false, current ? 'Cambió el televisor. Revisa lo que alcanzaste a grabar.'
        : 'Se perdió la conexión. Puedes revisar lo que alcanzaste a grabar.');
    }
    if (current?.deviceId !== remoteState?.deviceId && previewFrameUrl) clearPreviewFrame();
    if (appsDialog.open && current?.deviceId !== remoteState?.deviceId) void fetchLibrary();
    else if (appsDialog.open && library && current?.deviceId === library.deviceId &&
      (JSON.stringify(current.pinnedApps) !== JSON.stringify(library.pinned) ||
       JSON.stringify(current.hiddenApps) !== JSON.stringify(library.hiddenApps))) {
      library.pinned = current.pinnedApps || [];
      library.hiddenApps = current.hiddenApps || [];
      showLibrary();
    }
    if (scheduleData && current) {
      for (const app of current.pinnedApps || []) scheduleData.apps[app.key] = app.label;
    }
    remoteState = current;
    if (current) {
      const previewSupported = current.capabilities?.preview !== false;
      byId('togglePreview').hidden = !current.deviceId || !previewSupported;
      for (const id of ['captureFromMenu', 'captureFromTv']) byId(id).classList.toggle('capability-hidden', !localCapture || !previewSupported);
      if (!previewSupported && !preview.hidden) { preview.hidden = true; syncPreview(); }
      if (deviceData?.device?.id === current.deviceId && current.connected && !deviceData.connected) checkedDevice = '';
    }
    if (keyboardDialog.open) renderKeyboard();
    renderSleepTimer();
    if (timerData && current?.deviceId !== timerData.deviceId) void refreshTimer();
    if (previewChanged && !preview.hidden) syncPreview();
  });

  function formatRunTime(stamp) {
    return new Intl.DateTimeFormat('es-CO', {
      timeZone: scheduleData.timeZone, weekday: 'short', day: 'numeric', month: 'short',
      hour: 'numeric', minute: '2-digit'
    }).format(stamp);
  }

  function clockTime(time) {
    const [hours, minutes] = time.split(':').map(Number);
    return (hours % 12 || 12) + ':' + String(minutes).padStart(2, '0') + (hours < 12 ? ' a. m.' : ' p. m.');
  }

  function frequency(schedule) {
    if (schedule.repeat === 'manual') return 'Solo al tocar';
    if (schedule.repeat === 'daily') return 'Todos los días';
    if (schedule.repeat === 'once') {
      return new Intl.DateTimeFormat('es-CO', {
        timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric'
      }).format(new Date(schedule.date + 'T12:00:00Z'));
    }
    return [1, 2, 3, 4, 5, 6, 0].filter((day) => schedule.days.includes(day)).map((day) => weekdays[day]).join(', ');
  }

  function stepSummary(step) {
    if (step.type === 'youtube') return 'YouTube';
    if (step.type === 'app') return 'Abrir ' + scheduleData.apps[step.app];
    if (step.type === 'wait_app') return 'Esperar ' + scheduleData.apps[step.app];
    if (step.type === 'media') return scheduleData.mediaActions[step.action];
    if (step.type === 'mute') return step.enabled ? 'Silenciar' : 'Activar sonido';
    if (step.type === 'screen') return step.enabled ? 'Encender pantalla' : 'Modo audio';
    if (step.type === 'volume') return 'Volumen al ' + step.volume + '%';
    if (step.type === 'wait') return 'Esperar ' + step.seconds + ' s';
    if (step.type === 'remote_keys') {
      const presses = step.buttons.reduce((total, button) => total + button.times, 0);
      return presses + (presses === 1 ? ' pulsación' : ' pulsaciones');
    }
    return stepNames[step.type];
  }

  function ownsSchedule(schedule) {
    return Boolean(schedule.deviceId && schedule.deviceId === scheduleData.device?.id);
  }

  function scheduleCard(schedule) {
    const linked = ownsSchedule(schedule);
    const running = scheduleData.running?.scheduleId === schedule.id;
    const complete = Boolean(schedule.completedAt);
    const manual = schedule.repeat === 'manual';
    const row = node('li', 'schedule-item');
    row.dataset.schedule = schedule.id;
    const summary = node('div');
    summary.append(
      node('h3', '', schedule.name),
      node('p', 'product-muted', frequency(schedule) + (manual ? '' : ' · ' + clockTime(schedule.time))),
      node('p', 'product-muted', schedule.steps.map(stepSummary).join(' → '))
    );
    const tag = node('span', 'schedule-tag', running ? 'En curso'
      : !linked ? 'Por vincular' : manual ? 'Manual' : complete ? 'Finalizada' : schedule.enabled ? 'Activa' : 'Pausada');
    tag.dataset.state = running ? 'running' : linked && schedule.enabled ? 'active' : 'idle';
    const actions = node('div', 'product-actions');
    const edit = button(!linked && scheduleData.device ? 'Asignar al TV' : 'Editar', 'row-action');
    const toggle = button(schedule.enabled ? 'Pausar' : 'Activar', 'row-action');
    const run = button(manual ? 'Ejecutar ahora' : 'Probar ahora', 'row-action');
    run.prepend(icon('play-fill'));
    for (const [name, action] of [['edit', edit], ['toggle', toggle], ['run', run]]) {
      action.dataset.scheduleAction = name;
      action.disabled = running || name === 'run' && Boolean(scheduleData.running);
      actions.append(action);
    }
    toggle.hidden = !linked || complete || manual;
    run.hidden = !linked;
    row.append(summary, tag, actions);
    return row;
  }

  function renderHistory() {
    const history = scheduleData.history;
    byId('historyEmpty').hidden = Boolean(history.length);
    byId('historyToggle').hidden = history.length <= 4;
    byId('historyToggle').setAttribute('aria-expanded', String(showHistory));
    byId('historyToggle').textContent = showHistory ? 'Ver menos' : 'Ver más';
    const states = { done: 'Completada', failed: 'Con error', missed: 'No ejecutada', interrupted: 'Interrumpida', running: 'En curso' };
    byId('historyList').replaceChildren(...history.slice(0, showHistory ? history.length : 4).map((entry) => {
      const latest = scheduleData.running?.id === entry.id ? scheduleData.running : entry;
      const time = node('time', '', formatRunTime(latest.startedAt ?? latest.dueAt));
      time.dateTime = new Date(latest.startedAt ?? latest.dueAt).toISOString();
      const elapsed = latest.status === 'failed' ? ' · Paso ' + (latest.failedStep ?? latest.completedSteps + 1) + ' de ' + latest.totalSteps
        : latest.status === 'done' || latest.status === 'running' ? ' · ' + latest.completedSteps + ' de ' + latest.totalSteps + ' pasos' : '';
      const row = node('li');
      row.dataset.state = latest.status;
      const heading = node('div', 'history-entry-heading');
      heading.append(node('strong', '', latest.name), time);
      row.append(heading, node('p', 'history-state',
        states[latest.status] + (latest.trigger === 'shortcut' ? ' · Desde Control'
          : latest.trigger === 'manual' ? ' · Manual' : '') + elapsed));
      if (latest.error) row.append(node('p', 'history-error', latest.error));
      if (localCapture && latest.captureMime) {
        const see = button('Ver captura', 'row-action history-capture');
        see.prepend(icon('monitor'));
        see.dataset.runCapture = latest.id;
        row.append(see);
      }
      return row;
    }));
  }

  byId('historyList').addEventListener('click', (event) => {
    const see = event.target.closest('[data-run-capture]');
    if (see) openCapture(see, see.dataset.runCapture);
  });

  function renderShortcuts() {
    const list = byId('controlShortcuts');
    const shortcuts = scheduleData.schedules.filter((item) => item.shortcut && ownsSchedule(item));
    const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.shortcutId : '';
    byId('controlRoutines').hidden = !shortcuts.length;
    const groups = new Map();
    for (const schedule of shortcuts) {
      const info = routineInfo(schedule);
      if (!groups.has(info.app)) groups.set(info.app, []);
      const control = node('button', 'hw-key sys-btn routine-key', info.label);
      control.type = 'button';
      control.prepend(routineGlyph(info.glyph));
      control.dataset.shortcutId = schedule.id;
      control.disabled = Boolean(scheduleData.running) || startingShortcut || Boolean(recording);
      groups.get(info.app).push(control);
    }
    list.replaceChildren(...Array.from(groups, ([app, controls]) => {
      const row = node('li', 'routine-group');
      const actions = node('div', 'routine-group-actions');
      actions.append(...controls);
      row.append(routineMark(app), actions);
      return row;
    }));
    if (focusId) list.querySelector('[data-shortcut-id="' + CSS.escape(focusId) + '"]:not(:disabled)')?.focus();
    const recent = scheduleData.history.find((entry) => entry.id === activeShortcutId);
    if (recent && recent.status !== 'running') {
      activeShortcutId = '';
      notice('controlNotice', recent.status === 'done' ? 'Rutina completada.'
        : recent.error || 'La rutina se interrumpió. Revisa el historial.', recent.status !== 'done');
      if (routinesDialog.open) notice('routinesNotice', recent.status === 'done' ? 'Rutina completada.'
        : recent.error || 'La rutina se interrumpió.', recent.status !== 'done');
    }
    if (routinesDialog.open) renderRoutineLibrary();
  }
  byId('toggleControlRoutines').addEventListener('click', (event) => {
    const toggle = event.currentTarget;
    const expanded = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(expanded));
    byId('controlShortcuts').hidden = !expanded;
  });

  async function runShortcut(event) {
    const control = event.target.closest('[data-shortcut-id]');
    if (!control || startingShortcut || recording) return;
    const schedule = scheduleData.schedules.find((entry) => entry.id === control.dataset.shortcutId);
    if (!schedule) return;
    startingShortcut = true;
    renderShortcuts();
    try {
      const { run } = await api('schedules/' + schedule.id + '/run', 'POST', { source: schedule.shortcut ? 'shortcut' : 'manual' });
      activeShortcutId = run.id;
      notice('controlNotice', 'Ejecutando «' + schedule.name + '»…');
      if (routinesDialog.open) notice('routinesNotice', 'Ejecutando «' + schedule.name + '»…');
    } catch (error) {
      notice('controlNotice', error.message, true);
      if (routinesDialog.open) notice('routinesNotice', error.message, true);
    } finally {
      startingShortcut = false;
      await refreshSchedules();
      renderShortcuts();
    }
  }
  byId('controlShortcuts').addEventListener('click', runShortcut);
  byId('routineList').addEventListener('click', event => {
    const edit = event.target.closest('[data-edit-routine]');
    if (!edit) return void runShortcut(event);
    if (draft) return notice('routinesNotice', 'Guarda o cierra la programación que estabas editando primero.', true);
    const schedule = scheduleData?.schedules.find(item => item.id === edit.dataset.editRoutine);
    if (!schedule) return;
    routinesDialog.close();
    history.pushState(null, '', '#programaciones');
    activatePage(false);
    openEditor(schedule);
  });

  function renderSchedules() {
    const list = byId('scheduleList');
    const focused = document.activeElement;
    const choice = focused?.dataset.scheduleAction;
    const item = focused?.closest('[data-schedule]')?.dataset.schedule;
    const schedules = [...scheduleData.schedules].sort((a, b) => {
      const nextA = ownsSchedule(a) ? a.nextRunAt ?? Infinity : Infinity;
      const nextB = ownsSchedule(b) ? b.nextRunAt ?? Infinity : Infinity;
      return (nextA - nextB) || a.name.localeCompare(b.name, 'es');
    });
    const next = schedules.find((schedule) => ownsSchedule(schedule) && schedule.nextRunAt !== null);
    byId('newSchedule').disabled = false;
    const remoteEnabled = Array.isArray(scheduleData.remoteButtons);
    const caps = scheduleData.capabilities || {};
    for (const [type, supported] of Object.entries({ volume: caps.volumeAbsolute, screen: caps.screenMode, notice: caps.notices })) {
      const option = byId('newStepType').querySelector('option[value="' + type + '"]');
      option.disabled = option.hidden = supported === false;
    }
    byId('remoteKeysOption').disabled = !remoteEnabled;
    byId('remoteKeysOption').hidden = !remoteEnabled;
    byId('scheduleLoading').hidden = true;
    byId('scheduleEmpty').hidden = Boolean(schedules.length);
    byId('scheduleCount').textContent = schedules.length
      ? schedules.length + (schedules.length === 1 ? ' guardada' : ' guardadas') : 'Sin programaciones';
    byId('nextRunText').textContent = next ? next.name : 'Sin programaciones activas';
    byId('nextRunTime').textContent = next ? formatRunTime(next.nextRunAt) : '';
    list.replaceChildren(...schedules.map(scheduleCard));
    renderHistory();
    if (choice && item) {
      const newControl = list.querySelector('[data-schedule="' + CSS.escape(item) + '"] [data-schedule-action="' + choice + '"]');
      if (newControl && !newControl.disabled && !newControl.hidden) newControl.focus({ preventScroll: true });
    }
    const recent = scheduleData.history.find((entry) => entry.id === activeRunId);
    if (recent && recent.status !== 'running') {
      activeRunId = '';
      notice('scheduleNotice', recent.status === 'done'
        ? 'Prueba completada. Encontrarás el resultado en Historial.'
        : recent.error || 'La prueba se interrumpió. Consulta el historial.', recent.status !== 'done');
    }
  }

  async function refreshSchedules() {
    const version = ++readVersion;
    try {
      const data = await api('schedules');
      if (version !== readVersion) return scheduleData;
      scheduleData = data;
      if (destination.open) renderRecordingTest();
      if (scheduleLoadError) {
        scheduleLoadError = false;
        notice('scheduleNotice', '');
      }
      const key = JSON.stringify([data.schedules, data.running, data.history, data.device, data.remoteButtons, data.limits]);
      if (key !== scheduleKey) {
        scheduleKey = key;
        renderSchedules();
        renderShortcuts();
        renderRecorder();
        if (draft) editingDeviceNote(data.schedules.find((schedule) => schedule.id === draft.id));
      }
      return data;
    } catch (error) {
      if (version !== readVersion) return scheduleData;
      byId('scheduleLoading').hidden = true;
      scheduleLoadError = true;
      notice('scheduleNotice', error.message, true);
      return null;
    }
  }

  byId('historyToggle').addEventListener('click', () => {
    showHistory = !showHistory;
    renderHistory();
  });

  function repeatFields() {
    const repeat = byId('scheduleRepeat').value;
    const timed = repeat !== 'manual';
    byId('scheduleTimeField').hidden = !timed;
    byId('scheduleTimeZone').hidden = !timed;
    byId('scheduleTime').required = timed;
    byId('scheduleTime').disabled = !timed;
    byId('scheduleDateField').hidden = repeat !== 'once';
    byId('scheduleDate').required = repeat === 'once';
    byId('scheduleDate').disabled = repeat !== 'once';
    byId('scheduleDayField').hidden = repeat !== 'weekly';
  }

  function editingDeviceNote(schedule) {
    const device = scheduleData.device;
    const note = byId('editorDeviceNote');
    if (draft.deviceId !== (device?.id ?? null)) {
      const select = button(device ? 'Usar este TV' : 'Guardar sin TV');
      const label = device
        ? 'Selecciona ' + device.name + ' para guardar esta programación.'
        : 'Este computador cambió de televisor.';
      select.addEventListener('click', () => {
        draft.deviceId = device?.id ?? null;
        editingDeviceNote(schedule);
      });
      note.replaceChildren(label + ' ', select);
      return;
    }
    if (!device) {
      const link = node('a', 'product-link', 'Vincular TV');
      link.href = '#mi-tv';
      note.replaceChildren('Puedes guardar la programación. Para activarla, vincula un TV. ', link);
      return;
    }
    note.textContent = schedule && !ownsSchedule(schedule)
      ? 'Al guardar, la programación se asignará a ' + device.name + '.'
      : 'Se ejecutará en «' + device.name + '».';
    if (!device.canWake) note.append(' Configura el encendido remoto en Mi TV si lo dejas apagado.');
  }

  function openEditor(schedule, example = false, recorded = null) {
    if (!scheduleData || changingSchedule) return;
    const localNow = scheduleData.localNow;
    const nextHour = new Date(Date.parse(localNow + ':00Z') + 60 * 60_000).toISOString();
    draft = {
      id: schedule?.id, revision: schedule?.revision, deviceId: recorded?.deviceId ?? scheduleData.device?.id ?? null,
      steps: schedule ? structuredClone(schedule.steps) : recorded ? recorded.steps
        : example ? [{ type: 'power_on' }, { type: 'youtube', query: '' }] : [{ type: 'power_on' }]
    };
    byId('editorTitle').textContent = schedule ? 'Editar programación' : recorded ? 'Revisar rutina grabada' : 'Nueva programación';
    byId('scheduleName').value = schedule?.name || recorded?.name || (example ? 'Música de la mañana' : '');
    byId('scheduleRepeat').value = schedule?.repeat || (recorded ? 'manual' : 'daily');
    byId('scheduleTime').value = schedule?.time || (example ? '07:00' : nextHour.slice(11, 13) + ':00');
    byId('scheduleDate').min = schedule ? '' : localNow.slice(0, 10);
    byId('scheduleDate').value = schedule?.date || nextHour.slice(0, 10);
    const zone = new Intl.DateTimeFormat('es-CO', { timeZone: scheduleData.timeZone, timeZoneName: 'longGeneric' })
      .formatToParts().find((part) => part.type === 'timeZoneName')?.value || scheduleData.timeZone;
    byId('scheduleTimeZone').textContent = 'Los horarios usan la ' + zone + '.';
    byId('scheduleShortcut').checked = schedule?.shortcut ?? Boolean(recorded);
    populateRoutineFields('scheduleRoutine', schedule || recorded || {});
    byId('scheduleRoutineFields').hidden = !byId('scheduleShortcut').checked;
    byId('scheduleShortcut').onchange = event => { byId('scheduleRoutineFields').hidden = !event.target.checked; };
    const canCapture = localCapture && scheduleData.capabilities?.preview !== false;
    byId('scheduleCaptureField').hidden = !canCapture;
    byId('scheduleCaptureOnError').checked = canCapture && (schedule?.captureOnError ?? Boolean(recorded));
    byId('newStepType').querySelector('[value="bluetooth_device"]').hidden = scheduleData.device?.provider === 'android';
    byId('newStepType').value = 'youtube';
    for (const day of byId('scheduleDayField').querySelectorAll('input')) {
      day.checked = schedule?.days.includes(Number(day.value)) ?? false;
    }
    repeatFields();
    editingDeviceNote(schedule);
    renderSteps();
    notice('editorNotice', '');
    byId('deleteSchedule').hidden = !schedule;
    byId('scheduleOverview').hidden = true;
    byId('scheduleEditor').hidden = false;
    scrollToPageStart();
    byId('editorTitle').focus({ preventScroll: true });
  }

  function closeEditor() {
    if (changingSchedule) return;
    draft = null;
    byId('scheduleEditor').hidden = true;
    byId('scheduleOverview').hidden = false;
    if (page === 'programaciones') {
      scrollToPageStart();
      byId('schedulesTitle').focus({ preventScroll: true });
    }
    void refreshSchedules();
  }

  byId('newSchedule').addEventListener('click', () => openEditor(null));
  byId('useExample').addEventListener('click', () => openEditor(null, true));
  byId('leaveSchedule').addEventListener('click', closeEditor);
  byId('cancelSchedule').addEventListener('click', closeEditor);
  byId('scheduleRepeat').addEventListener('change', repeatFields);

  function stepOption(label, value) {
    const option = node('option', '', label);
    option.value = value;
    return option;
  }

  function stepInput(step, type, property, label, value, attributes, choices) {
    const field = node('label', 'product-field', label);
    const control = node(type === 'select' ? 'select' : 'input');
    if (type === 'select') {
      for (const [id, title] of choices || Object.entries(scheduleData.apps)) control.append(stepOption(title, id));
    } else {
      control.type = type;
    }
    for (const [key, setting] of Object.entries(attributes || {})) control.setAttribute(key, setting);
    control.value = String(value);
    control.required = true;
    control.addEventListener('input', () => {
      if (type === 'number') step[property] = control.valueAsNumber;
      else if (typeof value === 'boolean') step[property] = control.value === 'true';
      else step[property] = control.value;
    });
    field.append(control);
    return field;
  }

  function stepControl(action, index, symbol, disabled, unit = 'paso') {
    const control = node('button');
    const label = action + ' ' + unit + ' ' + (index + 1);
    control.type = 'button';
    control.title = label;
    control.setAttribute('aria-label', label);
    control.disabled = disabled;
    control.append(icon(symbol));
    return control;
  }

  function youtubeStepInput(step) {
    const field = stepInput(step, 'text', 'query', 'Canción o enlace de YouTube', step.query, {
      placeholder: 'Ej. Vivir mi vida, Marc Anthony', maxlength: '300'
    });
    const input = field.querySelector('input');
    const group = node('div', 'step-video');
    const actions = node('div', 'video-check');
    const check = button('Comprobar video', 'row-action');
    const detail = node('p', 'video-match');
    detail.setAttribute('role', 'status');
    if (step.videoId) detail.textContent = step.title || 'Enlace listo';
    actions.append(check, detail);
    group.append(field, actions);

    input.addEventListener('input', () => {
      delete step.videoId;
      delete step.title;
      detail.textContent = '';
      delete detail.dataset.state;
    });
    check.addEventListener('click', async () => {
      const query = input.value.trim();
      if (!query) {
        input.reportValidity();
        return;
      }
      check.disabled = true;
      detail.textContent = 'Buscando…';
      delete detail.dataset.state;
      try {
        const { video } = await api('youtube/resolve', 'POST', { query });
        if (input.value.trim() === query) {
          step.videoId = video.videoId;
          step.title = video.title;
          detail.textContent = video.title || 'Enlace listo';
        }
      } catch (error) {
        if (input.value.trim() === query) {
          detail.textContent = error.message;
          detail.dataset.state = 'error';
        }
      } finally {
        check.disabled = false;
      }
    });
    return group;
  }

  function remoteKeysInput(step, stepIndex) {
    const limits = scheduleData.limits;
    const choose = [['', 'Elige un botón'], ...scheduleData.remoteButtons];
    const group = node('fieldset', 'remote-sequence');
    const list = node('ol', 'remote-presses');
    const footer = node('div', 'remote-sequence-actions');
    const add = button('Agregar botón');
    add.prepend(icon('plus'));
    group.setAttribute('aria-label', 'Botones del paso ' + (stepIndex + 1));

    function move(from, to) {
      const [entry] = step.buttons.splice(from, 1);
      step.buttons.splice(to, 0, entry);
      renderRows(to);
    }

    function renderRows(focus) {
      list.replaceChildren(...step.buttons.map((entry, index) => {
        const row = node('li', 'remote-press');
        const number = node('span', 'remote-press-index', String(index + 1));
        number.setAttribute('aria-hidden', 'true');
        const key = stepInput(entry, 'select', 'key', 'Botón', entry.key, { 'aria-label': 'Botón ' + (index + 1) }, choose);
        const times = stepInput(entry, 'number', 'times', 'Veces', entry.times, {
          min: '1', max: String(limits.repeats), inputmode: 'numeric', 'aria-label': 'Pulsaciones del botón ' + (index + 1)
        });
        const controls = node('div', 'step-controls');
        const up = stepControl('Subir', index, 'caret-up', index === 0, 'botón');
        const down = stepControl('Bajar', index, 'caret-down', index === step.buttons.length - 1, 'botón');
        const remove = stepControl('Quitar', index, 'minus', step.buttons.length === 1, 'botón');
        up.addEventListener('click', () => move(index, index - 1));
        down.addEventListener('click', () => move(index, index + 1));
        remove.addEventListener('click', () => {
          step.buttons.splice(index, 1);
          renderRows(Math.min(index, step.buttons.length - 1));
        });
        controls.append(up, down, remove);
        row.append(number, key, times, controls);
        return row;
      }));
      add.disabled = step.buttons.length >= limits.buttonRows;
      if (focus !== undefined) list.children[focus]?.querySelector('select')?.focus();
    }

    add.addEventListener('click', () => {
      step.buttons.push({ key: '', times: 1 });
      renderRows(step.buttons.length - 1);
    });
    footer.append(stepInput(step, 'number', 'intervalMs', 'Pausa entre pulsaciones (ms)', step.intervalMs, {
      min: String(limits.intervalMin), max: String(limits.intervalMax), inputmode: 'numeric'
    }), add);
    group.append(list, footer);
    renderRows();
    return group;
  }

  function renderSteps(focusIndex) {
    const list = byId('scheduleSteps');
    list.replaceChildren(...draft.steps.map((step, index) => {
      const item = node('li', 'product-step');
      const heading = node('div', 'product-step-head');
      const number = node('span', 'step-order', String(index + 1));
      number.setAttribute('aria-hidden', 'true');
      const controls = node('div', 'step-controls');
      const up = stepControl('Subir', index, 'caret-up', index === 0);
      const down = stepControl('Bajar', index, 'caret-down', index === draft.steps.length - 1);
      const remove = stepControl('Quitar', index, 'minus', false);
      up.addEventListener('click', () => moveStep(index, -1));
      down.addEventListener('click', () => moveStep(index, 1));
      remove.addEventListener('click', () => {
        draft.steps.splice(index, 1);
        renderSteps(Math.min(index, draft.steps.length - 1));
      });
      controls.append(up, down, remove);
      heading.append(number, node('h3', '', stepNames[step.type]), controls);
      item.append(heading);
      if (step.type === 'youtube') {
        item.append(youtubeStepInput(step));
      } else if (step.type === 'app') {
        item.append(stepInput(step, 'select', 'app', 'Aplicación', step.app));
        const field = node('label', 'product-check');
        const confirm = node('input');
        confirm.type = 'checkbox';
        confirm.checked = step.waitForApp === true;
        confirm.addEventListener('change', () => { step.waitForApp = confirm.checked; });
        field.append(confirm, 'Esperar a que la aplicación aparezca');
        item.append(field);
      } else if (step.type === 'wait_app') {
        item.append(stepInput(step, 'select', 'app', 'Aplicación', step.app), stepInput(step, 'number', 'seconds',
          'Tiempo máximo (segundos)', step.seconds, { min: '1', max: '120' }));
      } else if (step.type === 'remote_keys') {
        item.append(remoteKeysInput(step, index));
      } else if (step.type === 'bluetooth_device') {
        item.append(stepInput(step, 'text', 'name', 'Nombre en el televisor', step.name, { maxlength: '80' }));
      } else if (step.type === 'media') {
        item.append(stepInput(step, 'select', 'action', 'Acción', step.action, {}, Object.entries(scheduleData.mediaActions)));
      } else if (step.type === 'mute') {
        item.append(stepInput(step, 'select', 'enabled', 'Sonido', step.enabled, {}, [['true', 'Silenciar'], ['false', 'Activar sonido']]));
      } else if (step.type === 'screen') {
        item.append(stepInput(step, 'select', 'enabled', 'Pantalla', step.enabled, {},
          [['false', 'Apagar imagen y conservar audio'], ['true', 'Encender imagen']]));
      } else if (step.type === 'notice') {
        item.append(stepInput(step, 'text', 'message', 'Mensaje', step.message, { maxlength: '200' }));
      } else if (step.type === 'volume') {
        item.append(stepInput(step, 'number', 'volume', 'Nivel de volumen (0 a 100)', step.volume, { min: '0', max: '100' }));
      } else if (step.type === 'wait') {
        item.append(stepInput(step, 'number', 'seconds', 'Segundos de espera', step.seconds, { min: '1', max: '120' }));
      }
      return item;
    }));
    const full = draft.steps.length >= scheduleData.limits.steps;
    byId('addScheduleStep').disabled = full;
    byId('newStepType').disabled = full;
    if (focusIndex !== undefined) {
      const item = list.children[focusIndex];
      const target = item?.querySelector('input, select') || item?.querySelector('button:not([disabled])') || byId('newStepType');
      target.focus();
    }
  }

  function moveStep(index, offset) {
    const [step] = draft.steps.splice(index, 1);
    const destination = index + offset;
    draft.steps.splice(destination, 0, step);
    renderSteps(destination);
  }

  byId('addScheduleStep').addEventListener('click', () => {
    const type = byId('newStepType').value;
    const defaults = {
      youtube: { query: '' }, app: { app: 'youtube', waitForApp: true }, wait_app: { app: 'spotify', seconds: 20 },
      media: { action: 'play' }, volume: { volume: 20 }, mute: { enabled: true }, screen: { enabled: false },
      bluetooth_device: { name: '' }, notice: { message: '' }, wait: { seconds: 10 }
    };
    if (type === 'remote_keys') {
      if (!scheduleData.limits) return;
      draft.steps.push({ type, buttons: [{ key: '', times: 1 }], intervalMs: scheduleData.limits.intervalDefault });
    } else draft.steps.push({ type, ...defaults[type] });
    renderSteps(draft.steps.length - 1);
  });

  async function changeSchedule(work, message, fromEditor = false) {
    if (changingSchedule) return;
    changingSchedule = true;
    const target = fromEditor ? 'editorNotice' : 'scheduleNotice';
    const save = byId('saveSchedule');
    save.disabled = true;
    save.setAttribute('aria-busy', 'true');
    byId('deleteSchedule').disabled = true;
    notice(target, '');
    let ok = false;
    try {
      await work();
      ok = true;
      notice('scheduleNotice', message);
    } catch (error) {
      notice(target, error.message, true);
      if (fromEditor) byId('editorNotice').scrollIntoView({ block: 'nearest' });
    } finally {
      changingSchedule = false;
      save.disabled = false;
      save.removeAttribute('aria-busy');
      byId('deleteSchedule').disabled = false;
      if (ok && fromEditor) closeEditor();
      else void refreshSchedules();
    }
  }

  byId('scheduleForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const repeat = byId('scheduleRepeat').value;
    const days = [...byId('scheduleDayField').querySelectorAll(':checked')].map((input) => Number(input.value));
    const body = {
      name: byId('scheduleName').value, repeat, time: byId('scheduleTime').value,
      date: byId('scheduleDate').value, days, steps: draft.steps, revision: draft.revision, expectedDeviceId: draft.deviceId,
      shortcut: byId('scheduleShortcut').checked, captureOnError: byId('scheduleCaptureOnError').checked,
      routineApp: byId('scheduleRoutineApp').value, routineIcon: byId('scheduleRoutineIcons').dataset.icon
    };
    const route = draft.id ? 'schedules/' + draft.id : 'schedules';
    void changeSchedule(() => api(route, draft.id ? 'PUT' : 'POST', body),
      draft.deviceId ? repeat === 'manual' ? 'Rutina guardada.' : 'Programación guardada.'
        : 'Programación guardada. Vincula un TV para usarla.', true);
  });

  byId('scheduleList').addEventListener('click', (event) => {
    const action = event.target.closest('[data-schedule-action]');
    if (!action) return;
    const id = action.closest('[data-schedule]').dataset.schedule;
    const schedule = scheduleData.schedules.find((item) => item.id === id);
    if (!schedule) return;
    const route = 'schedules/' + id;
    if (action.dataset.scheduleAction === 'edit') openEditor(schedule);
    if (action.dataset.scheduleAction === 'toggle') {
      void changeSchedule(() => api(route, 'PATCH', { enabled: !schedule.enabled, revision: schedule.revision }),
        schedule.enabled ? 'Programación pausada.' : 'Programación activada.');
    }
    if (action.dataset.scheduleAction === 'run') {
      void changeSchedule(async () => {
        const result = await api(route + '/run', 'POST');
        activeRunId = result.run.id;
      }, 'Prueba iniciada. Puedes seguirla en Historial.');
    }
  });

  const removeDialog = byId('removeScheduleDialog');
  byId('deleteSchedule').addEventListener('click', () => {
    byId('removeScheduleText').textContent = 'Se eliminará «' + byId('scheduleName').value.trim() + '» de tus programaciones.';
    removeDialog.returnValue = '';
    removeDialog.showModal();
  });
  removeDialog.addEventListener('close', () => {
    if (removeDialog.returnValue !== 'remove' || !draft?.id) return;
    void changeSchedule(() => api('schedules/' + draft.id, 'DELETE', { revision: draft.revision }),
      'Programación eliminada.', true);
  });

  function scrollToPageStart() {
    pages[page].scrollTop = 0;
    window.scrollTo(0, 0);
  }

  function activatePage(focus) {
    const route = location.hash.slice(1);
    page = Object.hasOwn(pages, route) ? route : 'control';
    if (page !== 'control') {
      if (recording) finishRecording(false, 'Grabación detenida al salir de Control.');
      if (!preview.hidden) setPreview(false);
    }
    document.body.dataset.tvPage = page;
    for (const [id, section] of Object.entries(pages)) section.hidden = page !== id;
    for (const link of pageLinks) {
      if (link.dataset.tvRoute === page) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (focus) scrollToPageStart();
    if (page === 'control') {
      void refreshSchedules();
      if (focus) renderRecorder();
    }
    if (page === 'programaciones') {
      void refreshSchedules();
      if (focus) byId(draft ? 'editorTitle' : 'schedulesTitle').focus({ preventScroll: true });
    }
    if (page === 'mi-tv') {
      void refreshDevice();
      if (focus) byId('deviceTitle').focus({ preventScroll: true });
    }
  }

  window.addEventListener('hashchange', () => activatePage(true));
  activatePage(false);
  void refreshTimer();
  window.setInterval(() => { if (!document.hidden && (timerDialog.open || timerData?.timer?.status === 'active')) renderSleepTimer(); }, 1000);
  void api('state').then((state) => {
    if (!remoteState) document.dispatchEvent(new CustomEvent('controller:tv-state', { detail: state }));
  }).catch(() => {});
  if (!location.hash) {
    void refreshDevice().then((data) => {
      if (data && !data.device && !location.hash) {
        history.replaceState(null, '', '#mi-tv');
        activatePage(false);
      }
    });
  }
  window.setInterval(() => {
    if (document.hidden) return;
    if (page === 'control' || timerDialog.open) void refreshTimer();
    if (page === 'mi-tv') void refreshDevice();
    if (page === 'control' || page === 'programaciones' && !draft) void refreshSchedules();
  }, 2000);
})();
