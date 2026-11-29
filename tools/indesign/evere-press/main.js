
const { app, ExportFormat, ExportRangeOrAllPages, JPEGOptionsQuality, JpegColorSpaceEnum, LinkStatus, SaveOptions, LocationOptions } = require('indesign');
const { storage, pluginManager } = require('uxp');
const { MeasurementUnits, AutoSizingTypeEnum, AutoSizingReferenceEnum, ColorModel, ColorSpace } = require('indesign');
const get = id => document.getElementById(id);
const origin = "https://qikhxlwthbtrwbrhryex.supabase.co";
const apiKey = "sb_publishable_itD8ySTzc0w6VIrC3XDCHQ_l5E27u0H";
const bucketPath = '/storage/v1/object/evere-press/';
let session;
let expiresAt = 0;
let refreshPending;
let pages = [];
const documents = new Map();
const openingPages = new Set();
const pageKey = row => row.issue + ':' + row.page;

function report(message) { get('status').textContent = message; }

async function request(path, options = {}, publicRequest = false) {
    if (!publicRequest && session && Date.now() >= expiresAt - 60000) {
        if (!refreshPending) refreshPending = authenticate('refresh_token', { refresh_token: session.refresh_token })
            .finally(() => { refreshPending = null; });
        await refreshPending;
    }
    const headers = { apikey: apiKey, ...options.headers };
    if (!publicRequest && session) headers.Authorization = 'Bearer ' + session.access_token;
    let response;
    try {
        response = await fetch(origin + path, { ...options, headers });
    } catch {
        throw new Error('뉴스룸 서버에 연결하지 못했습니다. 인터넷 연결과 플러그인의 네트워크 설정을 확인해 주세요.');
    }
    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (error.code === 'invalid_credentials' || error.error_code === 'invalid_credentials') {
            throw new Error('이메일 또는 비밀번호가 맞지 않습니다.');
        }
        if (error.code === 'email_not_confirmed' || error.error_code === 'email_not_confirmed') {
            throw new Error('뉴스룸 계정의 이메일 인증을 먼저 완료해 주세요.');
        }
        throw new Error(error.message || error.msg || error.error_description || ('요청 실패 (' + response.status + ')'));
    }
    return response;
}

async function authenticate(grant, fields) {
    session = await (await request('/auth/v1/token?grant_type=' + grant, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields)
    }, true)).json();
    expiresAt = Date.now() + session.expires_in * 1000;
}

let issues = [];
let pagesRequest = 0;

function selectedNumber(select, allowed) {
    const value = select.value;
    if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
        const number = Number(value);
        if (allowed.includes(number)) return number;
    }
    return allowed[select.selectedIndex] ?? allowed[0];
}

function options(select, rows, selected) {
    select.innerHTML = '';
    for (const [value, label] of rows) {
        const item = document.createElement('option');
        item.setAttribute('value', String(value));
        if (value === selected) item.setAttribute('selected', 'selected');
        item.textContent = label;
        select.appendChild(item);
    }
}

async function loadIssues() {
    const previous = selectedNumber(get('issue'), issues.map(row => row.issue));
    issues = await (await request('/rest/v1/evere_press_issues?select=issue,publication_date,page_count,is_extra&order=publication_date.desc,issue.desc')).json();
    const selected = issues.some(row => row.issue === previous) ? previous : issues[0]?.issue;
    options(get('issue'), issues.map(row => [row.issue, (row.is_extra ? '호외' : row.issue + '호') + ' · ' + row.publication_date]), selected);
    get('issue').disabled = !issues.length;
    await loadPages(selected);
}

function activeIssue() {
    return selectedNumber(get('issue'), issues.map(row => row.issue));
}

async function changeWork(row, action, lease = null) {
    return (await request('/rest/v1/rpc/evere_press_work_change', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({p_issue:row.issue,p_page:row.page,p_action:action,p_lease:lease})
    })).json();
}

const iconControls = new WeakMap();

function makeIconButton(label, iconName) {
    const control = document.createElement('div');
    control.className = 'press-button press-icon-button';
    control.setAttribute('role', 'button');
    control.setAttribute('tabindex', '0');
    control.setAttribute('aria-label', label);
    control.setAttribute('title', label);
    iconControls.set(control, { iconName, disabled: null });
    return control;
}

function setButtonDisabled(control, disabled) {
    const iconControl = iconControls.get(control);
    if (iconControl) {
        if (iconControl.disabled === disabled) return;
        const suffix = disabled ? '-disabled.png' : '.png';
        const icon = document.createElement('img');
        icon.setAttribute('src', './icons/' + iconControl.iconName + suffix);
        icon.setAttribute('alt', '');
        icon.setAttribute('aria-hidden', 'true');
        if (iconControl.icon) control.removeChild(iconControl.icon);
        control.appendChild(icon);
        iconControl.icon = icon;
        iconControl.disabled = disabled;
    } else if (control.getAttribute('aria-disabled') === String(disabled)) {
        return;
    }
    if (control.tagName.toUpperCase() === 'BUTTON') control.disabled = disabled;
    control.setAttribute('aria-disabled', String(disabled));
    control.setAttribute('tabindex', disabled ? '-1' : '0');
}

function bindButton(control, activate) {
    const run = event => {
        const disabled = iconControls.get(control)?.disabled ?? (control.getAttribute('aria-disabled') === 'true');
        if (!disabled) void activate(event);
    };
    control.addEventListener('click', run);
    if (control.tagName.toUpperCase() === 'BUTTON') return;
    control.addEventListener('keydown', event => {
        if ((event.key !== 'Enter' && event.key !== ' ') || event.repeat) return;
        event.preventDefault();
        run(event);
    });
}

function openDocument(row) {
    return [...documents.values()].find(state => state.owner === session?.user.id && state.doc.isValid
        && state.row.issue === row.issue && state.row.page === row.page);
}

function renderRows() {
    const container = get('page-rows');
    container.innerHTML = '';
    for (const row of pages) {
        const relation = row.evere_press_work;
        const work = Array.isArray(relation) ? relation[0] : relation;
        const editing = work?.expires_at && Date.parse(work.expires_at) > Date.now();
        const finalized = Boolean(work?.finalized_at);
        const line = document.createElement('div');
        line.className = 'press-row';
        line.setAttribute('role','row');
        const timestamp = row.updated_at
            ? new Date(Date.parse(row.updated_at) + 9 * 3600000).toISOString().slice(0,16).replace('T',' ')
            : '';
        const updated = timestamp ? timestamp.slice(5) : '–';
        for (const label of [row.page + '면', updated, finalized ? '강판' : editing ? '편집중 (' + work.editor_name + ')' : '-']) {
            const cell = document.createElement('span');
            cell.setAttribute('role','cell');
            cell.textContent = label;
            cell.setAttribute('title', label === updated && timestamp ? timestamp : label);
            line.appendChild(cell);
        }
        const actions = document.createElement('div');
        actions.className = 'press-row-actions';
        actions.setAttribute('role','cell');
        const open = makeIconButton('열기', 'edit');
        setButtonDisabled(open, finalized);
        bindButton(open, action(async () => {
            const existing = openDocument(row);
            if (existing) {
                app.activeDocument = existing.doc;
                return;
            }
            const key = pageKey(row);
            if (openingPages.has(key)) return;
            openingPages.add(key);
            try { await openPage(row); }
            finally {
                openingPages.delete(key);
                renderRows();
                await loadPages(activeIssue()).catch(error => report(error.message));
            }
        }));
        const push = makeIconButton('업로드', 'upload');
        setButtonDisabled(push, finalized);
        bindButton(push, action(async () => {
            const state = openDocument(row);
            if (!state) throw new Error('이 면을 먼저 열어 주세요.');
            if (state.pending) return;
            report(row.page + '면 업로드 중…');
            await enqueue(state);
        }));
        actions.appendChild(open);
        actions.appendChild(push);
        line.appendChild(actions);
        container.appendChild(line);
    }
}

async function loadPages(issue) {
    const current = ++pagesRequest;
    const result = !Number.isInteger(issue) || !issues.some(row => row.issue === issue) ? []
        : await (await request('/rest/v1/evere_press_pages?select=issue,page,revision,source_path,preview_path,updated_at,evere_press_work(editor_name,expires_at,finalized_at)&issue=eq.' + issue + '&order=page')).json();
    if (current !== pagesRequest) return;
    pages = result;
    renderRows();
}

function encodePath(path) { return path.split('/').map(encodeURIComponent).join('/'); }

function templateName(page) {
    if (page === 1) return 'front.indd';
    return page % 2 === 0 ? 'even.indd' : 'odd.indd';
}

async function readPageSource(row) {
    if (row.source_path) {
        const data = await request('/storage/v1/object/authenticated/evere-press/' + encodePath(row.source_path));
        return data.arrayBuffer();
    }
    const root = await storage.localFileSystem.getPluginFolder();
    const folder = await root.getEntry('templates');
    const file = await folder.getEntry(templateName(row.page));
    return file.read({ format: storage.formats.binary });
}

async function openPage(row) {
    if (documents.size && [...documents.values()].some(state => state.row.issue === row.issue && state.row.page === row.page)) {
        throw new Error('이미 열려 있는 면입니다.');
    }
    const owner = session.user.id;
    const lease = await changeWork(row,'claim');
    try {
        const root = await storage.localFileSystem.getDataFolder();
        const folder = await root.createFolder('issue-' + row.issue + '-page-' + row.page + '-' + Date.now());
        const file = await folder.createFile(row.issue + '-' + row.page + '.indd');
        await file.write(await readPageSource(row), { format: storage.formats.binary });
        const doc = app.open(file);
        const state = { doc, row, file, folder, owner, lease, queue: Promise.resolve(),
            pending: 0, savingLocally: false, manualSavePending: false, embedding: false, embedTimer: null };
        const id = doc.id;
        documents.set(id,state);
        doc.addEventListener('beforeSave', () => {
            state.manualSavePending = !state.savingLocally;
        });
        doc.addEventListener('afterSave', () => {
            if (!state.manualSavePending || state.savingLocally) return;
            state.manualSavePending = false;
            setTimeout(() => {
                if (state.doc.isValid && !state.pending) void enqueue(state).catch(reportSyncFailure);
            }, 200);
        });
        doc.addEventListener('afterLinksChanged', () => scheduleEmbedding(state));
        doc.addEventListener('afterClose', () => {
            setTimeout(() => { if (!doc.isValid) releaseClosedDocument(id, state); }, 150);
        });
        refreshOpenPagesMenu();
        report((issues.find(edition => edition.issue === row.issue)?.is_extra ? '호외' : row.issue + '호') + ' ' + row.page + '면을 열었습니다.');
    } catch (error) {
        await changeWork(row,'release',lease).catch(() => {});
        throw error;
    }
}

function releaseClosedDocument(id,state) {
    if (documents.get(id) !== state || state.releasing) return;
    state.releasing = true;
    void state.queue.then(() => changeWork(state.row,'release',state.lease))
        .catch(error => report(error.message))
        .finally(() => {
            documents.delete(id);
            refreshOpenPagesMenu();
            if (session) void loadPages(activeIssue()).catch(error => report(error.message));
        });
}

setInterval(async () => {
    if (!session) return;
    for (const [id,state] of documents) {
        if (!state.doc.isValid) {
            releaseClosedDocument(id,state);
            continue;
        }
        if (state.owner !== session.user.id) continue;
        try { await changeWork(state.row,'renew',state.lease); }
        catch (error) { report(error.message); }
    }
    try { await loadPages(activeIssue()); }
    catch (error) { report(error.message); }
}, 30000);

function exportPreview(doc, file) {
    if (doc.pages.length !== 1) throw new Error('한 면에 대응하는 1페이지 INDD 문서를 사용해 주세요.');
    const preferences = app.jpegExportPreferences;
    const keys = ['exportingSpread','jpegExportRange','jpegQuality','jpegColorSpace','exportResolution','useDocumentBleeds'];
    const previous = Object.fromEntries(keys.map(key => [key, preferences[key]]));
    try {
        preferences.exportingSpread = false;
        preferences.jpegExportRange = ExportRangeOrAllPages.EXPORT_ALL;
        preferences.jpegQuality = JPEGOptionsQuality.MAXIMUM;
        preferences.jpegColorSpace = JpegColorSpaceEnum.RGB;
        preferences.exportResolution = 240;
        preferences.useDocumentBleeds = false;
        doc.exportFile(ExportFormat.JPG, file, false);
    } finally {
        for (const key of keys) preferences[key] = previous[key];
    }
}

async function upload(path, bytes, contentType) {
    await request(bucketPath + encodePath(path), {
        method: 'POST', headers: { 'Content-Type': contentType }, body: bytes
    });
}

async function sync(state, bytes, jpeg) {
    if (!session || state.owner !== session.user.id) throw new Error('문서를 연 뉴스룸 계정으로 로그인해 주세요.');
    await changeWork(state.row,'renew',state.lease);
    const { issue, page, revision } = state.row;
    if (bytes.byteLength > 52428800) throw new Error('INDD 파일 크기가 50MiB를 넘습니다.');
    const prefix = session.user.id + '/' + issue + '/' + page + '/' + Date.now() + '-' + Math.random().toString(36).slice(2);
    await upload(prefix + '.indd', bytes, 'application/octet-stream');
    await upload(prefix + '.jpg', jpeg, 'image/jpeg');
    await changeWork(state.row,'renew',state.lease);
    const saved = await (await request('/rest/v1/evere_press_pages?issue=eq.' + issue + '&page=eq.' + page + '&revision=eq.' + revision, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ source_path: prefix + '.indd', preview_path: prefix + '.jpg', revision: revision + 1, updated_at: new Date().toISOString() })
    })).json();
    if (!saved.length) throw new Error('다른 편집자가 먼저 저장했습니다. 로컬 문서를 보관한 뒤 최신 파일을 다시 열어 주세요.');
    state.row = saved[0];
}

let snapshotNumber = 0;

const imageLink = /\.(?:ai|avif|bmp|dng|eps|gif|heic|heif|indd|jpe?g|pdf|png|psd|psb|svg|tiff?|webp)$/i;

function embedPlacedAssets(state, strict) {
    if (!state.doc.isValid || state.embedding) return;
    state.embedding = true;
    const failed = [];
    try {
        const links = state.doc.links.everyItem().getElements();
        for (const link of links) {
            if (!link.isValid || link.status === LinkStatus.LINK_EMBEDDED || !imageLink.test(link.name || '')) continue;
            try {
                if ([LinkStatus.LINK_MISSING, LinkStatus.LINK_INACCESSIBLE].includes(link.status)) throw new Error();
                link.unlink();
            } catch (error) {
                if (isOpenTransaction(error)) throw error;
                failed.push(link.name);
            }
        }
    } finally {
        state.embedding = false;
    }
    if (failed.length) {
        const message = '포함할 수 없는 배치 파일: ' + failed.join(', ');
        if (strict) throw new Error(message + '. 링크를 다시 연결한 뒤 업로드해 주세요.');
        report(message);
    }
}

function scheduleEmbedding(state) {
    if (state.embedding) return;
    clearTimeout(state.embedTimer);
    state.embedTimer = setTimeout(() => {
        try { embedPlacedAssets(state, false); }
        catch (error) { report(error.message); }
    }, 100);
}

function isOpenTransaction(error) {
    return Number(error.number) === 90940 || /open transactions?|열린\s*트랜잭션/i.test(error.message || '');
}

async function retryOnOpenTransaction(work, busyMessage = 'InDesign에서 문서 작업이 진행 중입니다. 텍스트 입력이나 열린 대화상자를 마친 뒤 업로드를 다시 눌러 주세요.') {
    for (const delay of [0, 180, 350, 700, 1100]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        try { return work(); }
        catch (error) {
            if (!isOpenTransaction(error)) throw error;
            if (delay === 1100) throw new Error(busyMessage);
        }
    }
}

async function captureSnapshot(state) {
    const number = ++snapshotNumber;
    const temp = [];
    try {
        const preview = await state.folder.createFile('preview-' + number + '.jpg');
        temp.push(preview);
        const source = await state.folder.createFile('upload-' + number + '.indd');
        temp.push(source);

        await retryOnOpenTransaction(() => embedPlacedAssets(state, true));
        await new Promise(resolve => setTimeout(resolve, 150));
        await retryOnOpenTransaction(() => {
            if (!state.doc.isValid) throw new Error('문서가 이미 닫혔습니다.');
            state.savingLocally = true;
            try {
                state.doc.saveACopy(source);
                if (state.doc.modified) state.doc.save();
            } finally {
                state.savingLocally = false;
            }
        });
        // Export from the exact INDD being uploaded, without changing the editor's open document.
        const previewDocument = await retryOnOpenTransaction(() => app.open(source, false));
        try {
            await retryOnOpenTransaction(() => exportPreview(previewDocument, preview));
        } finally {
            await retryOnOpenTransaction(() => {
                if (previewDocument.isValid) previewDocument.close(SaveOptions.NO);
            });
        }
        const [bytes, jpeg] = await Promise.all([source, preview].map(file => file.read({format:storage.formats.binary})));
        return { bytes, jpeg };
    } finally {
        await Promise.all(temp.map(file => file.delete().catch(() => {})));
    }
}

function reportSyncFailure(error) {
    report('웹 동기화 실패 · ' + error.message);
}

function enqueue(state) {
    if (!session || state.owner !== session.user.id) {
        return Promise.reject(new Error('웹 동기화에는 문서를 연 뉴스룸 계정이 필요합니다.'));
    }
    state.pending++;
    const operation = state.queue.then(async () => {
        const { bytes, jpeg } = await captureSnapshot(state);
        await sync(state, bytes, jpeg);
        return state.row.revision;
    }).finally(() => {
        state.pending--;
    }).then(revision => {
        report(pageLabel(state.row) + ' 웹 동기화 완료 · 버전 ' + revision);
        void loadPages(activeIssue()).catch(() => {});
    });
    state.queue = operation.catch(() => {});
    return operation;
}

function pageLabel(row) {
    return (issues.find(edition => edition.issue === row.issue)?.is_extra ? '호외' : row.issue + '호') + ' ' + row.page + '면';
}

let layoutMenu;
let pageMenuActions = [];

function findPanelAction(menu, label) {
    if (!menu?.isValid) return;
    const item = resolveItem(menu.menuItems, [label]);
    if (item) return item.associatedMenuAction;
    for (let index = 0; index < menu.submenus.length; index++) {
        const action = findPanelAction(menu.submenus.item(index), label);
        if (action) return action;
    }
}

function openPressPanel() {
    const panelLabel = '이브레 디지털조판시스템';
    const mainMenu = resolveItem(app.menus, ['Main', '$ID/Main']);
    const pluginsMenu = mainMenu && resolveItem(mainMenu.submenus, ['$ID/Plugins', 'Plugins', '플러그인']);
    let nativeAction;
    try { nativeAction = findPanelAction(pluginsMenu, panelLabel); }
    catch (error) { console.warn('플러그인 메뉴 탐색 실패', error); }
    const menuAction = nativeAction ?? resolveItem(app.menuActions, [panelLabel]);
    if (menuAction?.isValid && menuAction.enabled) {
        try {
            if (!menuAction.checked) menuAction.invoke();
            return;
        } catch (error) { console.warn('조판 패널 메뉴 실행 실패', error); }
    }
    const plugins = pluginManager?.plugins ?? pluginManager?.getPlugins?.() ?? [];
    const plugin = Array.from(plugins).find(item => item.id === 'kr.evere.press');
    if (typeof plugin?.showPanel !== 'function') {
        report('조판 패널을 여는 InDesign 명령을 찾지 못했습니다.');
        return;
    }
    Promise.resolve(plugin.showPanel('everePress')).catch(error => report(error.message));
}

function addLayoutMenuAction(label, handler) {
    const action = app.scriptMenuActions.add(label);
    action.eventListeners.add('onInvoke', handler);
    const item = layoutMenu.menuItems.add(action);
    return { item, action };
}

async function uploadActivePage() {
    const doc = app.activeDocument;
    const state = doc?.isValid && documents.get(doc.id);
    if (!state || state.owner !== session?.user.id) throw new Error('조판 패널에서 편집할 면을 먼저 열어 주세요.');
    if (state.pending) {
        report(pageLabel(state.row) + ' 업로드 중…');
        return;
    }
    report(pageLabel(state.row) + ' 업로드 중…');
    await enqueue(state);
}

function addOverflowFrame() {
    const doc = app.activeDocument;
    const selected = app.selection[0];
    const frame = selected?.textFramePreferences ? selected : selected?.parentTextFrames?.[0];
    if (!doc?.isValid || !frame?.isValid || !frame.parentStory?.isValid) {
        throw new Error('텍스트 프레임을 선택하거나 텍스트 안에 커서를 놓으세요.');
    }
    const tail = frame.parentStory.textContainers.at(-1);
    if (!tail?.isValid || !tail.textFramePreferences || !tail.parentPage?.isValid) {
        throw new Error('마지막 텍스트 프레임이 지면 위에 있어야 합니다.');
    }
    if (!tail.overflows) {
        report('넘치는 텍스트가 없습니다.');
        return;
    }
    if (tail.rotationAngle || tail.shearAngle) throw new Error('회전되거나 기울어진 프레임의 각도를 먼저 확인해 주세요.');

    const previousUnit = app.scriptPreferences.measurementUnit;
    let continuation;
    try {
        app.scriptPreferences.measurementUnit = MeasurementUnits.POINTS;
        const [top, left, bottom, right] = tail.geometricBounds;
        const preferences = tail.textFramePreferences;
        const inset = preferences.insetSpacing;
        const [padTop, padLeft, padBottom, padRight] = Array.isArray(inset) ? inset : [inset, inset, inset, inset];
        const columns = preferences.textColumnCount;
        const width = (right - left - padLeft - padRight - preferences.textColumnGutter * (columns - 1)) / columns;
        if (!Number.isFinite(width) || width <= 0) throw new Error('마지막 단 너비를 계산할 수 없습니다.');
        const x = right - padRight - width;
        let yellow = doc.colors.itemByName('이브레 넘친 텍스트 노랑');
        if (!yellow.isValid) {
            yellow = doc.colors.add({
                name: '이브레 넘친 텍스트 노랑', model: ColorModel.PROCESS,
                space: ColorSpace.CMYK, colorValue: [0, 0, 100, 0],
            });
        }
        continuation = tail.parentPage.textFrames.add(tail.itemLayer);
        continuation.geometricBounds = [bottom, x, bottom + Math.min(bottom - top, 72), x + width];
        continuation.fillColor = yellow;
        const next = continuation.textFramePreferences;
        next.textColumnCount = 1;
        next.insetSpacing = [padTop, 0, padBottom, 0];
        next.autoSizingType = AutoSizingTypeEnum.HEIGHT_ONLY;
        next.autoSizingReferencePoint = AutoSizingReferenceEnum.TOP_LEFT_POINT;
        next.useNoLineBreaksForAutoSizing = false;
        tail.nextTextFrame = continuation;
    } catch (error) {
        if (continuation?.isValid) continuation.remove();
        throw error;
    } finally {
        app.scriptPreferences.measurementUnit = previousUnit;
    }
    app.select(continuation);
    report(continuation.overflows ? '노란 프레임을 추가했습니다. 남은 넘친 텍스트를 확인해 주세요.' : '넘친 텍스트를 노란 프레임에 연결했습니다.');
}

function refreshOpenPagesMenu() {
    if (!layoutMenu?.isValid) return;
    try {
        for (const { item, action } of pageMenuActions) {
            if (item.isValid) item.remove();
            if (action.isValid) action.remove();
        }
        pageMenuActions = [];
        for (const state of documents.values()) {
            if (!state.doc.isValid) continue;
            pageMenuActions.push(addLayoutMenuAction(pageLabel(state.row), () => {
                if (!state.doc.isValid) return;
                app.activeDocument = state.doc;
            }));
        }
    } catch (error) {
        report('조판 면 메뉴를 갱신하지 못했습니다. ' + error.message);
    }
}

function resolveItem(collection, names) {
    for (const name of names) {
        try {
            const item = collection.item(name);
            if (item.isValid) return item;
        } catch {}
    }
}

function installLayoutMenu() {
    const mainMenu = resolveItem(app.menus, ['Main', '$ID/Main']);
    if (!mainMenu) throw new Error('InDesign 기본 메뉴를 찾지 못했습니다.');
    const menus = mainMenu.submenus;
    const fileMenu = resolveItem(menus, ['$ID/&File', '$ID/File', '파일', 'File', '&File']);
    const menuTitle = '조판(&J)';
    const previousMenu = resolveItem(menus, ['조판']);
    if (previousMenu) previousMenu.remove();
    layoutMenu = resolveItem(menus, [menuTitle, '조판(J)']);
    if (!layoutMenu) {
        try {
            layoutMenu = fileMenu
                ? menus.add(menuTitle, LocationOptions.BEFORE, fileMenu)
                : menus.add(menuTitle, LocationOptions.AT_BEGINNING);
        } catch {
            layoutMenu = menus.add(menuTitle, LocationOptions.AT_BEGINNING);
        }
    }
    const openPanelTitle = '이브레 디지털조판시스템 패널 열기(&O)';
    const existing = resolveItem(layoutMenu.menuItems, [openPanelTitle, '이브레 디지털조판시스템 패널 열기(O)', '패널 열기']);
    if (existing) existing.remove();
    addLayoutMenuAction(openPanelTitle, openPressPanel);
    for (const [title, handler] of [
        ['현재 면 업로드(&1)', uploadActivePage],
        ['넘친 텍스트 프레임 추가(&2)', addOverflowFrame],
    ]) {
        const oldAction = resolveItem(app.scriptMenuActions, [title, title.replace('&', '')]);
        if (oldAction) oldAction.remove();
        addLayoutMenuAction(title, () => {
            setTimeout(async () => {
                try { await handler(); }
                catch (error) { report(error.message); }
            }, 0);
        });
    }
    refreshOpenPagesMenu();
}

function action(work) {
    return async event => {
        event.preventDefault();
        try { await work(); }
        catch (error) { report(error.message); }
    };
}
const loginButton = get('login-submit');
async function submitLogin() {
    if (loginButton.getAttribute('aria-disabled') === 'true') return;
    const email = String(get('email').value || '').trim();
    const password = String(get('password').value || '');
    if (!email || !password) {
        report('뉴스룸 이메일과 비밀번호를 입력해 주세요.');
        return;
    }

    setButtonDisabled(loginButton,true);
    let stage = '계정 인증';
    report(stage + ' 중…');
    try {
        await authenticate('password', { email, password });
        stage = '뉴스룸 권한 확인';
        report(stage + ' 중…');
        const rows = await (await request('/rest/v1/evere_members?select=role,removed_at&id=eq.' + encodeURIComponent(session.user.id))).json();
        const member = rows[0];
        if (!member || member.removed_at || !['owner','director','department_head','reporter'].includes(member.role)) {
            throw new Error('조판 기능은 유효한 뉴스룸 기자 계정부터 사용할 수 있습니다.');
        }
        stage = '발행 계획 불러오기';
        report(stage + ' 중…');
        await loadIssues();
        get('login').hidden = true;
        get('workspace').hidden = false;
        report(issues.length ? '로그인했습니다.' : '등록된 발행 계획이 없습니다. 뉴스룸에서 먼저 등록해 주세요.');
    } catch (error) {
        session = null;
        report(stage + ' 실패 · ' + error.message);
    } finally {
        get('password').value = '';
        setButtonDisabled(loginButton,false);
    }
}
bindButton(loginButton, submitLogin);
for (const id of ['email', 'password']) {
    get(id).addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        void submitLogin();
    });
}
get('issue').onchange = action(() => loadPages(selectedNumber(get('issue'), issues.map(row => row.issue))));
bindButton(get('reload'), action(loadIssues));
bindButton(get('logout'), action(async () => {
    if (documents.size) throw new Error('열린 조판 문서를 닫은 뒤 로그아웃해 주세요.');
    session = null;
    get('workspace').hidden = true;
    get('login').hidden = false;
    report('로그아웃했습니다.');
}));

setTimeout(() => {
    try { installLayoutMenu(); }
    catch (error) { console.warn('상단 조판 메뉴 등록 실패', error); }
}, 100);
