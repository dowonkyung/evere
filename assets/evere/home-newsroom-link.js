import { supabase } from './supabase.js';

const shortcut = document.querySelector('#evere-header')?.shadowRoot?.querySelector('[data-newsroom-shortcut]');
const eligible = new Set(['reporter', 'department_head', 'director', 'owner']);
const roleCheckInterval = 5 * 60 * 1000;
let identity;
let request = 0;
let checkedAt = 0;
let pending = false;

if (shortcut && !new URLSearchParams(location.search).has('preview')) {
    supabase.auth.onAuthStateChange((_event, session) => {
        const id = session?.user?.id;
        if (id !== identity) {
            identity = id;
            request++;
            checkedAt = 0;
            pending = false;
            shortcut.hidden = true;
        }
        if (!id || pending || Date.now() - checkedAt < roleCheckInterval) return;
        const current = request;
        pending = true;
        setTimeout(async () => {
            try {
                if (current !== request) return;
                const { data, error } = await supabase.from('evere_members').select('role')
                    .eq('id', id).is('removed_at', null).maybeSingle();
                if (current !== request) return;
                if (!error) checkedAt = Date.now();
                shortcut.hidden = Boolean(error) || !eligible.has(data?.role);
            } catch {
                if (current === request) shortcut.hidden = true;
            } finally {
                if (current === request) pending = false;
            }
        }, 0);
    });
}
