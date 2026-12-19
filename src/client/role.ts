import type { StatusPayload } from '../shared/protocol.ts';
import { ROLES, ROLE_IDS } from '../shared/roles.ts';
import { request } from './net.ts';

// Rôle de l'utilisateur dans l'appel : bouton « Rôle » en haut de l'écran et petite fenêtre de
// choix. Le rôle est retenu pour le thème actif ; changeable hors appel seulement.

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const el = {
  button: $<HTMLButtonElement>('#btn-role'),
  name: $('#role-name'),
  dialog: $<HTMLDialogElement>('#role-dialog'),
  form: $<HTMLFormElement>('#role-form'),
  options: $('#role-options'),
  precision: $<HTMLTextAreaElement>('#role-precision'),
  error: $('#role-error'),
  save: $<HTMLButtonElement>('#role-save'),
  themeName: $('#role-theme-name'),
};

let status: StatusPayload | null = null;
let notify: (text: string, isError?: boolean) => void = () => {};

export function applyRoleStatus(s: StatusPayload, onNotify: typeof notify): void {
  status = s;
  notify = onNotify;
  const r = s.theme?.role;
  const label = r?.label ?? '…';
  el.name.textContent = label;
  el.button.classList.toggle('unset', !r || r.id === 'libre');
  el.button.disabled = !s.theme || !!s.themeLoading;
  el.button.title = s.listening ? `Role: ${label} (can be changed after the call)` : 'Your role in the call (R)';
  for (const node of document.querySelectorAll('.role-label')) node.textContent = label;
}

export function openRole(): void {
  const t = status?.theme;
  if (!t) return;
  if (status?.listening) {
    notify('Stop the call before changing your role.', true);
    return;
  }
  el.themeName.textContent = t.nom;
  el.options.innerHTML = ROLE_IDS.map(
    (id) => `<label class="role-option"><input type="radio" name="role" value="${id}"${id === t.role.id ? ' checked' : ''} />
      <span><b>${esc(ROLES[id].label)}</b><small>${esc(ROLES[id].resume)}</small></span></label>`,
  ).join('');
  el.precision.value = t.role.precision;
  el.error.textContent = '';
  if (!el.dialog.open) el.dialog.showModal();
  el.options.querySelector<HTMLInputElement>('input:checked')?.focus();
}

el.button.addEventListener('click', openRole);
el.dialog.querySelector('[data-close]')!.addEventListener('click', () => el.dialog.close());

// « Autre » : le rôle se décrit dans les précisions.
el.options.addEventListener('change', (e) => {
  if ((e.target as HTMLInputElement).value === 'autre' && !el.precision.value.trim()) el.precision.focus();
});

el.form.addEventListener('submit', async (e) => {
  if ((e.submitter as HTMLButtonElement | null)?.value === 'cancel') return; // fermeture normale de la fenêtre
  e.preventDefault();
  const t = status?.theme;
  const id = el.options.querySelector<HTMLInputElement>('input:checked')?.value;
  if (!t || !id) return;
  el.save.disabled = true;
  el.error.textContent = '';
  try {
    const res = await request(`/api/themes/${encodeURIComponent(t.id)}/role`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, precision: el.precision.value }),
    });
    const body = (await res.json().catch(() => ({}))) as { erreur?: string };
    if (!res.ok) throw new Error(body.erreur ?? `Error ${res.status}`);
    el.dialog.close();
    notify(`Role saved for “${t.nom}”.`);
  } catch (err) {
    el.error.textContent = (err as Error).message;
  } finally {
    el.save.disabled = false;
  }
});
