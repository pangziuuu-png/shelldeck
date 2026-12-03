import { h, call } from './util';
import { icon } from './icons';
import { settings } from './settings';

/**
 * Lock screen, from the reference design (Open Design index.html, 2026-12-01): large clock, product
 * name + vault state, a pill-shaped password field with show / submit buttons, a "why a master key"
 * disclosure and a footer. Colours follow the current theme (dark / light / 跟随系统 via data-theme).
 * The design blurs the workbench underneath; here the workbench isn't built until unlocked, so the
 * backdrop is a theme-coloured gradient, or the lock screen picture chosen in 设置 → 锁屏背景图.
 *
 * Class names .lock / .btn.pri stay on the root and the submit button: test harnesses use them.
 */
const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function strength(pw: string) {
  if (!pw) return 0;
  let s = 0;
  if (pw.length >= 6) s++;
  if (pw.length >= 10) s++;
  if (/[a-z]/i.test(pw) && /\d/.test(pw)) s++;
  if (/[^a-z0-9]/i.test(pw) || (/[a-z]/.test(pw) && /[A-Z]/.test(pw))) s++;
  return Math.max(1, Math.min(4, s));
}

export interface LockState { hasVault: boolean; dir: string }

export function lockScreen(root: HTMLElement, st: LockState, logo: () => Node, onUnlocked: () => void) {
  const first = !st.hasVault;
  const el = h('div', { class: 'lock vault', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'lkT', 'aria-describedby': 'lkD', 'data-state': 'idle' });

  // Backdrop: the chosen picture, or the theme gradient (CSS). The veil keeps text readable on any picture.
  const bg = h('div', { class: 'lk-bg', 'aria-hidden': 'true' });
  const pic = settings().lockBg;
  if (pic) window.sd.bg.read(pic).then((u) => { if (u) { bg.style.backgroundImage = `url("${u}")`; el.classList.add('has-pic'); } }).catch(() => undefined);

  const msgs: Record<string, HTMLElement> = {};
  const pills: Record<string, HTMLElement> = {};
  const msg = (id: string, kind: '' | 'err' | 'warn', text: string) => {
    const m = msgs[id];
    m.className = `lk-msg${kind ? ' ' + kind : ''}`;
    m.replaceChildren(...(text ? [icon(kind === 'err' ? 'alert' : 'info'), h('span', null, text)] : []));
  };
  const bad = (id: string, on: boolean) => { pills[id].dataset.invalid = String(on); };

  const input = (id: string, ph: string, ac: string) =>
    h('input', { id, type: 'password', autocomplete: ac, spellcheck: false, placeholder: ph, 'aria-describedby': `${id}M` }) as HTMLInputElement;
  const pw = input('lkPw', first ? '设置主密码（至少 6 位）' : '输入主密码', first ? 'new-password' : 'current-password');
  const pw2 = first ? input('lkPw2', '再次输入主密码', 'new-password') : null;
  const go = h('button', { type: 'submit', class: 'lk-go btn pri', 'aria-label': first ? '创建并进入' : '解锁', title: first ? '创建并进入' : '解锁（Enter）' }, icon('send'));
  const eye = h('button', { type: 'button', class: 'lk-eye', 'aria-pressed': 'false', 'aria-label': '显示密码', title: '显示密码' }, icon('eye'));
  const pill = (id: string, inp: HTMLInputElement, ...btns: Node[]) => {
    msgs[id] = h('div', { class: 'lk-msg', id: `${id}M`, 'aria-live': 'polite' });
    pills[id] = h('div', { class: 'lk-pill' }, h('label', { class: 'sr-only', for: id }, inp.placeholder), inp, ...btns);
    return [pills[id], msgs[id]];
  };

  const meterT = h('b', null, '—');
  const meter = h('div', { class: 'lk-meter', 'data-lv': '0', 'aria-hidden': 'true' },
    h('span', { class: 'bars' }, h('i'), h('i'), h('i'), h('i')), h('span', null, '强度 ', meterT));

  const form = h('form', { class: 'lk-form', novalidate: true },
    first
      ? [...pill('lkPw', pw, eye), meter, ...pill('lkPw2', pw2!, go),
        h('div', { class: 'lk-note' }, h('b', null, '主密码无法找回。'), '忘了只能清空数据重来，建议存进你的密码管理器。')]
      : pill('lkPw', pw, eye, go));

  const time = h('span', { class: 'lk-time' });
  const date = h('span', { class: 'lk-date' });
  const pad = (n: number) => String(n).padStart(2, '0');
  const tick = () => {
    const d = new Date();
    time.replaceChildren(pad(d.getHours()), h('span', { class: 'colon' }, ':'), pad(d.getMinutes()));
    date.textContent = `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${WEEK[d.getDay()]}`;
  };
  tick();
  const clock = setInterval(() => { if (!el.isConnected) return clearInterval(clock); tick(); }, 1000);

  // 2026-12-02 (user): the unlock screen shows only clock, date and the password field — no
  // 「ShellDeck · 保险库已锁定」 line, no 「为什么要主密码？」, no connection / certificate count
  // (on a shared computer that count also tells a passer-by what's inside). First run keeps the
  // 首次使用 line and the note: it explains what the master password is for.
  const who = h('div', { class: 'lk-who' },
    first && h('div', { class: 'lk-id', id: 'lkT' }, logo(), h('span', { class: 'nm' }, 'ShellDeck'),
      h('span', { class: 'st' }, icon('shield'), '首次使用')),
    !first && h('span', { class: 'sr-only', id: 'lkT' }, 'ShellDeck 已锁定'),
    h('p', { class: 'sr-only', id: 'lkD' }, first
      ? '首次使用，请设置主密码。所有密码、私钥和证书都会用它加密保存在本机。主密码无法找回，请牢记。'
      : '输入主密码解锁。'),
    form,
    first && h('details', { class: 'lk-more' }, h('summary', null, icon('chev'), '为什么要主密码？'),
      h('div', { class: 'lk-body' }, '连接密码、SSH 私钥和证书都用主密码加密后保存在这台电脑上，不会上传。没有主密码，谁也读不出来，包括 ShellDeck 自己。',
        h('dl', null, h('dt', null, '加密'), h('dd', null, 'AES-256-GCM'), h('dt', null, '密钥派生'), h('dd', null, 'scrypt（N=32768）'),
          h('dt', null, '数据目录'), h('dd', null, st.dir)))));

  el.append(bg,
    h('div', { class: 'lk-main' }, h('div', { class: 'lk-clock', 'aria-hidden': 'true' }, time, date), who),
    h('div', { class: 'lk-foot' }, h('span', { class: 'hint' }, `v${__APP_VERSION__}`)));

  // ---- behaviour ----
  const caps = (e: KeyboardEvent) => {
    if (!e.getModifierState) return;
    const on = e.getModifierState('CapsLock'), m = msgs.lkPw;
    if (on && !m.classList.contains('err')) msg('lkPw', 'warn', '大写锁定已打开');
    else if (!on && m.classList.contains('warn')) msg('lkPw', '', '');
  };
  pw.addEventListener('keydown', caps);
  pw.addEventListener('keyup', caps);
  eye.addEventListener('click', () => {
    const show = eye.getAttribute('aria-pressed') !== 'true';
    eye.setAttribute('aria-pressed', String(show));
    eye.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    eye.title = show ? '隐藏密码' : '显示密码';
    pw.type = show ? 'text' : 'password';
    if (pw2) pw2.type = pw.type;
    pw.focus();
  });
  pw.addEventListener('input', () => {
    if (el.dataset.state === 'error') { el.dataset.state = 'idle'; bad('lkPw', false); msg('lkPw', '', ''); }
    if (first) {
      const lv = strength(pw.value);
      meter.dataset.lv = String(lv);
      meterT.textContent = ['—', '弱', '一般', '较强', '强'][lv];
      if (pw.value.length >= 6 && pills.lkPw.dataset.invalid === 'true') { bad('lkPw', false); msg('lkPw', '', ''); }
    }
  });
  if (pw2) {
    pw.addEventListener('blur', () => { if (pw.value && pw.value.length < 6) { bad('lkPw', true); msg('lkPw', 'err', '主密码至少 6 位'); } });
    pw2.addEventListener('input', () => { if (pw2.value === pw.value) { bad('lkPw2', false); msg('lkPw2', '', ''); } });
    pw2.addEventListener('blur', () => { if (pw2.value && pw2.value !== pw.value) { bad('lkPw2', true); msg('lkPw2', 'err', '两次输入不一致'); } });
  }

  let busy = false;
  const setBusy = (on: boolean) => {
    busy = on;
    pw.readOnly = on;
    if (pw2) pw2.readOnly = on;
    if (on) { go.setAttribute('aria-busy', 'true'); go.replaceChildren(h('span', { class: 'lk-spin', 'aria-hidden': 'true' })); }
    else { go.removeAttribute('aria-busy'); go.replaceChildren(icon('send')); }
  };
  const fail = (text: string) => {
    setBusy(false);
    el.dataset.state = 'error';
    bad('lkPw', true);
    msg('lkPw', 'err', text);
    who.style.animation = 'none'; void who.offsetWidth; who.style.animation = ''; // replay the shake
    pw.focus(); pw.select();
  };
  const submit = async () => {
    if (busy) return;
    const v = pw.value;
    if (!v) { bad('lkPw', true); msg('lkPw', 'err', '主密码不能为空'); pw.focus(); return; }
    if (pw2) {
      if (v.length < 6) { bad('lkPw', true); msg('lkPw', 'err', '主密码至少 6 位'); pw.focus(); return; }
      if (pw2.value !== v) { bad('lkPw2', true); msg('lkPw2', 'err', '两次输入不一致'); pw2.focus(); return; }
    }
    setBusy(true);
    try {
      await call('unlock', v);
    } catch (e: any) {
      return fail(e.message);
    }
    el.dataset.state = 'ok';
    go.removeAttribute('aria-busy');
    go.replaceChildren(icon('check'));
    msg('lkPw', '', '');
    const quick = matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => { clearInterval(clock); onUnlocked(); }, quick ? 0 : 320);
    }, quick ? 0 : 200);
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  // Clicking the button directly (harnesses do this) also goes through submit().
  go.addEventListener('click', (e) => { e.preventDefault(); submit(); });

  // Keep Tab inside the lock screen.
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = [...el.querySelectorAll<HTMLElement>('input, button, summary')].filter((x) => x.offsetParent);
    if (!f.length) return;
    const i = f.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
  });

  root.replaceChildren(el);
  setTimeout(() => pw.focus(), 40);
}
