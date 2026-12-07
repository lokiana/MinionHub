const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readJSON, saveJSON } = require('./store.cjs');
const { normalizeWeeklyLimit } = require('./codex.cjs');

const primaryId = 'default';
const signedOut = () => ({ signedIn: false, email: null, plan: null });
const sameEmail = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

class ChatAccounts {
  constructor({ localRoot, createBridge, onChange, detachShared }) {
    this.file = path.join(localRoot, 'chat-accounts.json');
    this.labels = readJSON(this.file, () => ({ [primaryId]: '' }));
    this.createBridge = createBridge;
    this.onChange = onChange;
    this.detachShared = detachShared;
    this.sessions = new Map();
    for (const id of Object.keys(this.labels)) {
      if (id !== primaryId && !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Некорректный профиль ChatGPT.');
      this.init(id);
    }
  }

  init(id) {
    const session = { id, account: signedOut(), models: [], modelStamp: 0, weeklyLimit: null, limitRevision: 0 };
    this.sessions.set(id, session);
    this.attachBridge(session);
    return session;
  }

  attachBridge(session) {
    const bridge = this.createBridge(session.id, raw => {
      if (session.bridge !== bridge || !session.account.signedIn || session.changing) return;
      const limit = normalizeWeeklyLimit(raw);
      if (limit) {
        ++session.limitRevision;
        session.weeklyLimit = limit;
        this.onChange();
      }
    });
    session.bridge = bridge;
  }

  setLabel(id, email) {
    const labels = { ...this.labels, [id]: email };
    saveJSON(this.file, labels);
    this.labels = labels;
  }

  add() {
    if ([...this.sessions.values()].some(s => s.loginUntil)) throw new Error('Сначала завершите или отмените открытый вход в ChatGPT.');
    const empty = [...this.sessions.values()].find(s => s.id !== primaryId && !this.labels[s.id] && !s.account.signedIn && !s.changing);
    if (empty) return empty;
    const id = randomUUID();
    this.setLabel(id, '');
    return this.init(id);
  }

  get(id) {
    const session = this.sessions.get(id);
    if (!session) throw new Error('Аккаунт не найден на этом устройстве.');
    return session;
  }

  binding(id, expectedEmail) {
    const { account, changing } = this.get(id);
    if (changing || !account.signedIn || !account.email) throw new Error('Для назначения войдите в этот аккаунт ChatGPT.');
    if (!sameEmail(expectedEmail, account.email)) throw new Error('Пользователь изменился. Выберите аккаунт ещё раз.');
    return { id, email: account.email };
  }

  forOffice(office) {
    const binding = office.chatAccount;
    const session = this.sessions.get(binding ? binding.id : primaryId);
    if (!session || session.changing || !session.account.signedIn) return null;
    if (binding && !sameEmail(binding.email, session.account.email)) return null;
    return session;
  }

  runner(office) {
    const session = this.forOffice(office);
    if (!session) return null;
    const { bridge } = session;
    const binding = office.chatAccount;
    if (!binding) return bridge;
    return { run: async options => {
      const current = await bridge.account();
      if (!current.signedIn || !sameEmail(current.email, binding.email) || this.forOffice(office) !== session) {
        void this.refresh(session);
        throw new Error('Войдите в назначенный аккаунт ChatGPT или измените его в настройках проекта.');
      }
      options.signal?.throwIfAborted();
      return bridge.run(options);
    }};
  }

  snapshot() {
    return [...this.sessions.values()].map(s => ({
      ...s.account, id: s.id, email: s.account.email || this.labels[s.id], models: s.models,
      signedIn: s.account.signedIn && !s.changing, pendingLogin: !!s.loginUntil,
      weeklyLimit: s.weeklyLimit && (!s.weeklyLimit.resetsAt || Date.parse(s.weeklyLimit.resetsAt) > Date.now()) ? s.weeklyLimit : null
    }));
  }

  refresh(s, force = false) {
    if (s.changing || this.closed) return;
    if (s.refreshing) return s.refreshing;
    s.refreshing = this.read(s, force).finally(() => {
      s.refreshing = null;
      if (!this.closed) this.onChange();
    });
    return s.refreshing;
  }

  async read(s, force) {
    try {
      const account = await s.bridge.account();
      if (s.changing || this.closed) return;
      const identityChanged = !s.account.signedIn || !sameEmail(account.email, s.account.email);
      s.account = account;
      if (!account.signedIn || identityChanged) {
        s.models = [];
        s.weeklyLimit = null;
        ++s.limitRevision;
      }
      if (!account.signedIn) return;
      this.endLogin(s);
      if (account.email && account.email !== this.labels[s.id]) this.setLabel(s.id, account.email);
      const revision = s.limitRevision;
      await Promise.all([
        s.bridge.rateLimits().then(raw => {
          if (revision === s.limitRevision) s.weeklyLimit = normalizeWeeklyLimit(raw);
        }, () => { if (revision === s.limitRevision) s.weeklyLimit = null; }),
        (force || identityChanged || Date.now() - s.modelStamp > 15 * 60_000) && s.bridge.models().then(models => {
          s.models = models;
          s.modelStamp = Date.now();
        }, err => { account.error = 'Список моделей недоступен. ' + err.message; })
      ]);
    } catch (error) {
      s.account = { ...signedOut(), error: error.message };
      s.models = [];
      s.weeklyLimit = null;
    }
  }

  endLogin(s) {
    clearInterval(s.loginTimer);
    s.loginUntil = 0;
    s.loginUrl = null;
  }

  async login(s, open) {
    if (s.account.signedIn || s.changing) throw new Error('Состояние аккаунта изменилось. Обновите профиль.');
    if ([...this.sessions.values()].some(other => other.loginUntil)) throw new Error('Сначала завершите или отмените открытый вход в ChatGPT.');
    s.loginUntil = Date.now() + 8 * 60_000;
    s.changing = true;
    try {
      await s.refreshing;
      const { url } = await s.bridge.login();
      const auth = new URL(url);
      if (auth.protocol !== 'https:' || !/(^|\.)(openai\.com|chatgpt\.com)$/i.test(auth.hostname)) throw new Error('Неизвестный адрес страницы входа.');
      s.loginUrl = auth.href;
      await open(auth.href);
      s.loginTimer = setInterval(() => {
        if (Date.now() >= s.loginUntil) {
          this.endLogin(s);
          if (!s.account.signedIn) s.bridge.shutdown();
        }
        void this.refresh(s);
      }, 4000);
    } catch (error) {
      this.endLogin(s);
      s.bridge.shutdown();
      throw error;
    } finally { s.changing = false; this.onChange(); }
  }

  async logout(s) {
    if (s.changing) throw new Error('Дождитесь завершения операции с аккаунтом.');
    s.changing = true;
    const pending = !!s.loginUntil;
    this.endLogin(s);
    try {
      await s.refreshing;
      if (pending && !s.account.signedIn) {
        s.bridge.shutdown();
      } else if (s.id === primaryId && this.detachShared()) {
        s.bridge.shutdown();
        this.attachBridge(s);
      } else {
        await s.bridge.logout();
      }
      s.account = signedOut();
      s.models = [];
      s.weeklyLimit = null;
      ++s.limitRevision;
    } finally { s.changing = false; this.onChange(); }
  }

  close() {
    this.closed = true;
    for (const s of this.sessions.values()) {
      this.endLogin(s);
      s.bridge.shutdown();
    }
  }
}

module.exports = { ChatAccounts, primaryId };
