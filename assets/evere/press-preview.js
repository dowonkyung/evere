import { supabase } from './supabase.js';
import { previewPath } from './press-preview-source.js?v=1';

const get = id => document.getElementById('proof-' + id);
const params = new URLSearchParams(location.search);
const store = supabase.storage.from('evere-press');
const viewport = get('sheet');
const pages = get('pages');
const status = get('status');
const zoomIn = get('zoom-in');
const zoomOut = get('zoom-out');
const spreadButton = get('spread');
const images = new Map();
let zoom = 1;
let spread = false;
let drag;

function readNumber(key, low, high) {
    const raw = params.get(key);
    const value = Number(raw);
    if (!raw || !/^\d+$/.test(raw) || !Number.isInteger(value) || value < low || value > high) {
        throw new Error('지면 번호를 확인해 주세요.');
    }
    return value;
}

function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
}

function applyZoom(value, point) {
    if (pages.hidden) return;
    const old = pages.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    const x = point?.clientX ?? (view.left + viewport.clientWidth / 2);
    const y = point?.clientY ?? (view.top + viewport.clientHeight / 2);
    const across = Math.min(1, Math.max(0, (x - old.left) / (old.width || 1)));
    const down = Math.min(1, Math.max(0, (y - old.top) / (old.height || 1)));
    zoom = Math.max(.5, Math.min(4, value));
    const fitWidth = Math.min(viewport.clientWidth - 28, spread ? 2200 : 1100);
    pages.style.width = Math.max(1, fitWidth * zoom) + 'px';
    viewport.classList.toggle('is-zoomed', zoom > 1);
    zoomOut.disabled = zoom === .5;
    zoomIn.disabled = zoom === 4;
    const next = pages.getBoundingClientRect();
    viewport.scrollLeft += next.left + next.width * across - x;
    viewport.scrollTop += next.top + next.height * down - y;
}

zoomIn.onclick = () => applyZoom(zoom * 1.25);
zoomOut.onclick = () => applyZoom(zoom / 1.25);
pages.ondblclick = event => applyZoom(zoom > 1 ? 1 : 2, event);
get('close').onclick = () => window.close();
new ResizeObserver(() => applyZoom(zoom)).observe(viewport);

pages.onpointerdown = event => {
    if (zoom <= 1 || !event.isPrimary || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
};
window.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moving && Math.hypot(dx, dy) < 4) return;
    drag.moving = true;
    viewport.classList.add('is-dragging');
    viewport.scrollLeft = drag.left - dx;
    viewport.scrollTop = drag.top - dy;
});
function finishDrag() {
    drag = null;
    viewport.classList.remove('is-dragging');
}
window.addEventListener('pointerup', finishDrag);
window.addEventListener('pointercancel', finishDrag);
window.addEventListener('blur', finishDrag);

async function loadImage(row, label) {
    if (!images.has(row.page)) {
        images.set(row.page, (async () => {
            const path = previewPath(row);
            if (!path) throw new Error('등록된 미리보기가 없습니다.');
            const { data, error } = await store.createSignedUrl(path, 900);
            if (error || !data?.signedUrl) throw new Error('미리보기를 불러올 권한을 확인해 주세요.');
            const image = new Image();
            image.alt = label + ' ' + row.page + '면';
            image.draggable = false;
            image.src = data.signedUrl;
            await image.decode();
            return image;
        })().catch(error => {
            images.delete(row.page);
            throw error;
        }));
    }
    return images.get(row.page);
}

async function load() {
    const issue = readNumber('issue', 0, 2147483647);
    const page = readNumber('page', 1, 200);
    const { data: auth, error: authError } = await supabase.auth.getSession();
    if (authError || !auth.session) throw new Error('뉴스룸에 로그인한 뒤 지면 창을 열어 주세요.');
    const left = page - page % 2;
    const [edition, proof] = await Promise.all([
        supabase.from('evere_press_issues').select('publication_date,is_extra').eq('issue', issue).maybeSingle(),
        supabase.from('evere_press_pages').select('page,revision,source_path,preview_path').eq('issue', issue)
            .in('page', page === 1 ? [page] : [left, left + 1]),
    ]);
    if (edition.error || proof.error) throw new Error('지면 정보를 불러오지 못했습니다.');
    const rows = new Map(proof.data.map(row => [row.page, row]));
    if (!edition.data || !rows.has(page)) throw new Error('이 지면을 볼 권한이 없거나 등록된 지면이 없습니다.');
    const date = edition.data.publication_date;
    const label = Number(date.slice(5, 7)) + '월 ' + Number(date.slice(8, 10)) + '일자 · 이브레 ' +
        (edition.data.is_extra ? '호외' : issue + '호');
    const setTitle = numbers => {
        const title = label + ' ' + numbers.join('·') + '면';
        get('title').textContent = title;
        document.title = title + ' | 지면 미리보기';
    };
    setTitle([page]);
    const primary = await loadImage(rows.get(page), label);
    pages.replaceChildren(primary);
    pages.hidden = false;
    applyZoom(1);
    showStatus('');

    if (page === 1 || !rows.has(left) || !rows.has(left + 1)) return;
    spreadButton.disabled = false;
    spreadButton.onclick = async () => {
        spreadButton.disabled = true;
        try {
            const numbers = spread ? [page] : [left, left + 1];
            const sheets = await Promise.all(numbers.map(number => loadImage(rows.get(number), label)));
            spread = numbers.length === 2;
            pages.replaceChildren(...sheets);
            setTitle(numbers);
            const viewLabel = spread ? '단면 보기' : '양면 보기';
            spreadButton.setAttribute('aria-label', viewLabel);
            spreadButton.title = viewLabel;
            spreadButton.querySelector('[data-view-icon="single"]').toggleAttribute('hidden', !spread);
            spreadButton.querySelector('[data-view-icon="spread"]').toggleAttribute('hidden', spread);
            spreadButton.setAttribute('aria-pressed', String(spread));
            applyZoom(1);
            viewport.scrollTo(0, 0);
            showStatus('');
        } catch {
            showStatus('양면 미리보기를 불러오지 못했습니다.');
        } finally {
            spreadButton.disabled = false;
        }
    };
}

load().catch(error => showStatus(error.message));
