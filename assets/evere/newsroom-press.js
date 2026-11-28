import { previewPath } from './press-preview-source.js?v=1';

import { supabase } from './supabase.js';

const byId = id => document.getElementById('press-' + id);
const store = supabase.storage.from('evere-press');
const plan = byId('plan');
const issueSelect = byId('issue');
const pageFilter = byId('page-filter');
const gallery = byId('gallery');
let generation = 0;
let issueGeneration = 0;
let issuePlans = new Map();
const editionLabel = row => row.is_extra ? '호외' : row.issue + '호';
let canFinalize = false;
let releaseBusy = false;
const releaseActions = byId('release-actions');
const pdfButton = byId('download-pdf');
const publishButton = byId('publish-edition');
const publishedLink = byId('public-edition');

function result(response) {
    if (response.error) throw response.error;
    return response.data;
}

function notify(message = '') {
    byId('status').textContent = message;
}

async function listIssues(preferred = issueSelect.value) {
    const request = ++issueGeneration;
    const rows = result(await supabase.from('evere_press_issues')
        .select('issue,publication_date,page_count,is_extra').order('publication_date', { ascending: false }).order('issue', { ascending: false }));
    if (request !== issueGeneration) return;
    issuePlans = new Map(rows.map(row => [String(row.issue), row]));
    byId('edit-plan').disabled = !rows.length;
    issueSelect.replaceChildren(...rows.map(row => new Option(
        editionLabel(row) + ' · ' + row.publication_date + ' · ' + row.page_count + '면', row.issue
    )));
    if (rows.some(row => String(row.issue) === String(preferred))) issueSelect.value = preferred;
    await listPages();
}

async function listPages() {
    const request = ++generation;
    releaseActions.hidden = true;
    publishedLink.hidden = true;
    const issue = issueSelect.value;
    const edition = issuePlans.get(issue);
    const date = edition?.publication_date;
    byId('heading').textContent = date ? '지면 모니터링 (' + Number(date.slice(5, 7)) + '월 ' + Number(date.slice(8, 10)) + '일자)' : '지면 모니터링';
    const pages = issue === '' ? [] : result(await supabase.from('evere_press_pages')
        .select('issue,page,revision,source_path,preview_path,updated_at,evere_press_work(editor_name,expires_at,finalized_at)').eq('issue', issue).order('page'));
    const paths = [...new Set(pages.map(previewPath).filter(Boolean))];
    const urls = paths.length ? result(await store.createSignedUrls(paths, 900)) : [];
    if (request !== generation) return;
    const previews = new Map(urls.map(row => [row.path, row.signedUrl]));
    const filter = pageFilter.value;
    pageFilter.replaceChildren(new Option('전면',''), ...pages.map(row => new Option(row.page + '면', row.page)));
    pageFilter.value = pages.some(row => String(row.page) === filter) ? filter : '';
    gallery.replaceChildren(...pages.filter(row => !pageFilter.value || String(row.page) === pageFilter.value).map(row => {
        const preview = previews.get(previewPath(row));
        const card = document.createElement(preview ? 'a' : 'article');
        card.className = 'press-page';
        const work = row.evere_press_work;
        const editing = Date.parse(work?.expires_at) > Date.now();
        const finalized = Boolean(work?.finalized_at);
        card.dataset.finalized = String(Boolean(work?.finalized_at));
        const title = document.createElement('strong');
        title.textContent = editionLabel(edition || row) + ' ' + row.page + '면';
        const thumb = document.createElement('span');
        thumb.className = 'press-page-thumb';
        if (preview) {
            const image = new Image();
            image.loading = 'lazy';
            image.src = preview;
            image.alt = '';
            thumb.append(image);
        } else thumb.textContent = '미리보기 없음';
        const meta = document.createElement('span');
        meta.className = 'press-page-meta';
        const state = finalized ? '강판' : editing
            ? '편집중 (' + work.editor_name + ')' : row.revision ? '편집본 저장' : '초안';
        const time = work?.finalized_at || row.updated_at;
        meta.textContent = time ? state + ' · ' +
            new Intl.DateTimeFormat('ko-KR', {dateStyle:'short', timeStyle:'short', timeZone:'Asia/Seoul'}).format(new Date(time)) : state;
        card.append(title, thumb, meta);
        if (preview) {
            const params = new URLSearchParams({issue: row.issue, page: row.page});
            card.href = '/newsroom/press-preview/?' + params;
            card.target = '_blank';
            card.rel = 'noopener';
            card.setAttribute('aria-label', title.textContent + ' 미리보기 새 창');
            card.addEventListener('click', event => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                const popup = window.open('', '_blank', 'popup,width=1060,height=860,resizable=yes,scrollbars=yes');
                if (!popup) return;
                event.preventDefault();
                popup.opener = null;
                popup.location.replace(card.href);
            });
        }
        if (!canFinalize || (!finalized && (!row.revision || !row.preview_path))) return card;
        const group = document.createElement('article');
        group.className = 'press-page-actions';
        const finish = document.createElement('button');
        finish.type = 'button';
        finish.className = 'press-finalize';
        finish.textContent = finalized ? '강판 해제' : '강판';
        finish.setAttribute('aria-label', title.textContent + ' ' + finish.textContent);
        finish.disabled = editing;
        finish.onclick = async () => {
            finish.disabled = true;
            try {
                result(await supabase.rpc('evere_press_work_change', {
                    p_issue: row.issue, p_page: row.page, p_action: finalized ? 'reopen' : 'finalize'
                }));
                await listPages();
            } catch (error) {
                notify(error.message);
                finish.disabled = editing;
            }
        };
        group.append(card, finish);
        return group;
    }));
    releaseActions.hidden = !canFinalize || !edition || pages.length !== edition.page_count ||
        !pages.every(row => row.preview_path && row.evere_press_work?.finalized_at &&
            !(Date.parse(row.evere_press_work.expires_at) > Date.now()));
    notify(pages.length ? '' : '등록된 발행 계획이 없습니다.');
}

function handle(form, work, errorStatus = notify) {
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        try { await work(); }
        catch (error) { errorStatus(error.message); }
        finally { button.disabled = false; }
    });
}

handle(plan, async () => {
    const fields = new FormData(plan);
    const values = { p_date: fields.get('date'), p_pages: Number(fields.get('pages')) };
    let issue = Number(fields.get('issue'));
    if (fields.get('kind') === 'extra') {
        issue = result(await supabase.rpc('evere_create_extra_press_issue', values));
    } else {
        result(await supabase.rpc('evere_create_press_issue', { ...values, p_issue: issue }));
    }
    plan.reset();
    syncPlanKind();
    await listIssues(issue);
});
const refresh = work => () => work().catch(error => notify(error.message));
byId('refresh').onclick = refresh(listIssues);
issueSelect.onchange = refresh(async () => { pageFilter.value = ''; await listPages(); });
pageFilter.onchange = refresh(listPages);

export function showPress(member) {
    canFinalize = ['owner','director'].includes(member.role);
    plan.hidden = !canFinalize;
    byId('edit-plan').hidden = !canFinalize;
    refresh(listIssues)();
}

function syncPlanKind() {
    const extra = plan.elements.kind.value === 'extra';
    plan.querySelector('[data-press-issue-number]').hidden = extra;
    plan.elements.issue.disabled = extra;
}
plan.elements.kind.addEventListener('change', syncPlanKind);
syncPlanKind();

const editDialog = byId('edit-dialog');
const editForm = byId('edit-form');
const removalFields = byId('remove-pages');
const removalOptions = byId('remove-options');
const editStatus = byId('edit-status');
let editingPlan = null;

function requiredRemovals() {
    const count = editForm.elements.pages.valueAsNumber;
    return Number.isInteger(count) && count >= 1 && count <= 200
        ? Math.max(0, editingPlan.page_count - count) : 0;
}

function selectedRemovals() {
    return [...removalOptions.querySelectorAll('input:checked')].map(input => Number(input.value));
}

function syncRemovalFields() {
    const required = requiredRemovals();
    removalFields.hidden = !required;
    if (!required) for (const input of removalOptions.querySelectorAll('input:checked')) input.checked = false;
    byId('remove-counter').textContent = '삭제할 면 ' + required + '개 중 ' + selectedRemovals().length + '개 선택';
}

byId('edit-plan').onclick = () => {
    editingPlan = issuePlans.get(issueSelect.value);
    if (!canFinalize || !editingPlan) return;
    byId('edit-title').textContent = editionLabel(editingPlan) + ' 발행 계획 수정';
    editForm.elements.issue.value = editingPlan.issue;
    editForm.elements.issue.disabled = editingPlan.is_extra;
    editForm.querySelector('[data-edit-issue-number]').hidden = editingPlan.is_extra;
    editForm.elements.date.value = editingPlan.publication_date;
    editForm.elements.pages.value = editingPlan.page_count;
    editStatus.textContent = '';
    const checks = Array.from({ length: editingPlan.page_count }, (_, index) => {
        const label = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.value = index + 1;
        label.append(check, (index + 1) + '면');
        return label;
    });
    removalOptions.replaceChildren(...checks);
    syncRemovalFields();
    editDialog.showModal();
};
editForm.elements.pages.addEventListener('input', syncRemovalFields);
removalOptions.addEventListener('change', syncRemovalFields);
const editSave = editForm.querySelector('[type="submit"]');
const deletePlan = byId('delete-plan');
editDialog.addEventListener('cancel', event => { if (editSave.disabled || deletePlan.disabled) event.preventDefault(); });
editDialog.querySelector('form[method="dialog"]').addEventListener('submit', event => {
    if (editSave.disabled || deletePlan.disabled) event.preventDefault();
});

handle(editForm, async () => {
    if (!editingPlan || !canFinalize) return;
    const removed = selectedRemovals();
    if (removed.length !== requiredRemovals()) {
        editStatus.textContent = '줄어드는 면수만큼 삭제할 면을 선택해 주세요.';
        return;
    }
    if (removed.length && !window.confirm(removed.map(page => page + '면').join(', ') +
        '을 발행 계획에서 삭제할까요? 남은 면은 순서대로 다시 번호가 매겨집니다.')) return;
    const issue = editingPlan.issue;
    const nextIssue = editingPlan.is_extra ? issue : editForm.elements.issue.valueAsNumber;
    editStatus.textContent = '저장 중입니다.';
    result(await supabase.rpc('evere_save_press_plan', {
        p_issue: issue, p_new_issue: nextIssue, p_expected_date: editingPlan.publication_date, p_expected_count: editingPlan.page_count,
        p_date: editForm.elements.date.value, p_pages: editForm.elements.pages.valueAsNumber, p_remove: removed,
    }));
    editDialog.close();
    pageFilter.value = '';
    await listIssues(nextIssue).catch(() => notify('계획을 저장했습니다. 목록을 새로고침해 주세요.'));
}, message => { editStatus.textContent = message; });

deletePlan.addEventListener('click', async () => {
    if (!canFinalize || !editingPlan || editSave.disabled || deletePlan.disabled) return;
    const plan = editingPlan;
    if (!window.confirm(editionLabel(plan) + ' (' + plan.publication_date +
        ')의 발행 계획과 전체 ' + plan.page_count + '면을 지면 모니터링에서 삭제할까요?')) return;
    deletePlan.disabled = editSave.disabled = true;
    editStatus.textContent = '삭제 중입니다.';
    try {
        result(await supabase.rpc('evere_delete_press_plan', {
            p_issue: plan.issue, p_expected_date: plan.publication_date, p_expected_count: plan.page_count,
        }));
        editDialog.close();
        pageFilter.value = '';
        await listIssues().catch(() => notify('계획을 삭제했습니다. 목록을 새로고침해 주세요.'));
    } catch (error) {
        editStatus.textContent = error.message;
    } finally {
        deletePlan.disabled = editSave.disabled = false;
    }
});

async function releaseEdition(publish) {
    const edition = issuePlans.get(issueSelect.value);
    if (!edition || !canFinalize || releaseActions.hidden || releaseBusy) return;
    if (publish && !window.confirm(editionLabel(edition) + '의 모든 강판본을 공개 지면보기에 송출할까요?')) return;
    releaseBusy = pdfButton.disabled = publishButton.disabled = true;
    notify(publish ? '지면을 송출하는 중입니다.' : 'PDF를 만드는 중입니다.');
    try {
        const paths = result(await supabase.rpc('evere_press_finalized_previews', {
            p_issue: edition.issue, p_publish: publish,
        }));
        if (publish) {
            if (String(edition.issue) === issueSelect.value) {
                publishedLink.href = '/epaper/?issue=' + edition.issue + '&page=1';
                publishedLink.hidden = false;
            }
            notify('지면보기 송출을 완료했습니다.');
        } else {
            await downloadEditionPdf(edition, paths);
            notify('PDF 출력을 완료했습니다.');
        }
    } catch (error) {
        notify(error.message || '강판본 처리에 실패했습니다.');
    } finally {
        releaseBusy = pdfButton.disabled = publishButton.disabled = false;
    }
}

async function downloadEditionPdf(edition, paths) {
    const { PDFDocument } = await import('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm');
    const bytes = await buildEditionPdf(PDFDocument, paths);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '이브레-' + editionLabel(edition) + '-' + edition.publication_date + '.pdf';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function buildEditionPdf(PDFDocument, paths) {
    const pdf = await PDFDocument.create();
    for (const path of paths) {
        const blob = result(await store.download(path));
        const image = await pdf.embedJpg(await blob.arrayBuffer());
        // InDesign exports each finalized preview at 240 pixels per inch.
        const width = image.width * 72 / 240;
        const height = image.height * 72 / 240;
        const page = pdf.addPage([width, height]);
        page.drawImage(image, { x: 0, y: 0, width, height });
    }
    return pdf.save();
}
pdfButton.onclick = () => void releaseEdition(false);
publishButton.onclick = () => void releaseEdition(true);
