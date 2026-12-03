import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addUsage, emptyUsage, subUsage } from './threads.js';
import { estimateCost, loadPricing, PRICING_CURRENCY } from './pricing.js';

export const LEDGER_VERSION = 1;

const USAGE_KEYS = ['input', 'cached', 'cacheWrite', 'output', 'reasoning', 'total'];
const DAY_MS = 86400 * 1000;
const LOCK_OWNERS = new Map();

function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function defaultLedgerFile(env = process.env) {
  return env.AGENT_TOKEN_METER_HISTORY || path.join(os.homedir(), '.agent-token-meter', 'history.json');
}

export function dayKey(ts) {
  const date = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function copyUsage(usage) {
  const copy = emptyUsage();
  for (const key of USAGE_KEYS) copy[key] = Number(usage?.[key]) || 0;
  return copy;
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function accumulator() {
  return { usage: emptyUsage(), costTotal: 0, hasPriced: false, acusTotal: 0, hasAcus: false };
}

function addBucket(acc, bucket, pricing) {
  for (const [model, rawUsage] of Object.entries(bucket?.models || {})) {
    const usage = copyUsage(rawUsage);
    acc.usage = addUsage(acc.usage, usage);
    const estimate = estimateCost(usage, model, pricing.table);
    if (estimate) {
      acc.costTotal += estimate.cost;
      acc.hasPriced = true;
    }
  }
  if (typeof bucket?.acus === 'number' && bucket.acus > 0) {
    acc.acusTotal += bucket.acus;
    acc.hasAcus = true;
  }
}

function finish(acc) {
  return {
    usage: acc.usage,
    cost: acc.hasPriced ? acc.costTotal : null,
    acus: acc.hasAcus ? acc.acusTotal : null,
  };
}

function localDateRange(now, count) {
  const end = new Date(now);
  const dates = [];
  for (let offset = count - 1; offset >= 0; offset--) {
    const date = new Date(end);
    date.setDate(end.getDate() - offset);
    dates.push(dayKey(date.getTime()));
  }
  return dates;
}

function dayBuckets(days, date) {
  return days[date] || {};
}

export class UsageLedger {
  constructor({ file = defaultLedgerFile(), retentionDays = 400, now = () => Date.now() } = {}) {
    this.file = file;
    this.retentionDays = retentionDays;
    this.now = now;
    this.days = {};
    this.seen = {};
    this.dirty = false;
    this.detachCurrent = null;
    this.warned = false;
    this.readOnly = false;
    this.loadedMtimeMs = null;
    this.lockPath = null;
    this.lockHeld = false;
    this.exitListener = null;
  }

  fileMtimeMs() {
    try {
      return fs.statSync(this.file).mtimeMs;
    } catch {
      return null;
    }
  }

  load() {
    this.days = {};
    this.seen = {};
    this.dirty = false;
    const loadedMtimeMs = this.fileMtimeMs();
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      if (!this.readOnly && error.code !== 'ENOENT' && error instanceof SyntaxError) this.renameCorrupt();
      this.loadedMtimeMs = loadedMtimeMs;
      return this;
    }
    if (parsed?.version !== LEDGER_VERSION || !isObject(parsed.days) || !isObject(parsed.seen)) {
      if (!this.readOnly) this.renameCorrupt();
      this.loadedMtimeMs = loadedMtimeMs;
      return this;
    }
    this.days = parsed.days;
    this.seen = parsed.seen;
    this.loadedMtimeMs = loadedMtimeMs;
    return this;
  }

  renameCorrupt() {
    try {
      fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
    } catch {}
  }

  observe(store) {
    const stores = store?.stores ? Object.values(store.stores) : [store];
    let added = false;
    for (const source of stores) {
      if (!source?.providerId || !(source.threads instanceof Map)) continue;
      const providerId = source.providerId;
      for (const thread of source.threads.values()) {
        if (!thread?.id) continue;
        const key = `${providerId}\u0000${thread.id}`;
        const previous = this.seen[key] || { byModel: {}, acus: null };
        const byModel = {};
        const date = dayKey(thread.updatedAt || this.now());
        let bucket = null;
        const ensureBucket = () => {
          if (!bucket) {
            this.days[date] ||= {};
            bucket = this.days[date][providerId] ||= { models: {}, acus: 0 };
            bucket.models ||= {};
            if (typeof bucket.acus !== 'number') bucket.acus = 0;
          }
          return bucket;
        };

        for (const [model, rawUsage] of Object.entries(thread.byModel || {})) {
          const current = copyUsage(rawUsage);
          byModel[model] = current;
          const old = copyUsage(previous.byModel?.[model]);
          const delta = current.total < old.total ? current : subUsage(current, old);
          if (USAGE_KEYS.some((usageKey) => delta[usageKey] > 0)) {
            const providerDay = ensureBucket();
            providerDay.models[model] = addUsage(providerDay.models[model] || emptyUsage(), delta);
            added = true;
          }
        }

        let acus = null;
        if (typeof thread.acus === 'number') {
          acus = thread.acus;
          const delta = previous.acus == null ? thread.acus : thread.acus < previous.acus ? thread.acus : thread.acus - previous.acus;
          if (delta > 0) {
            ensureBucket().acus += delta;
            added = true;
          }
        }

        const next = { at: this.now(), byModel, acus };
        if (JSON.stringify(this.seen[key]) !== JSON.stringify(next)) {
          this.seen[key] = next;
          this.dirty = true;
        }
      }
    }
    return added;
  }

  prune() {
    const now = this.now();
    const oldestDay = dayKey(now - this.retentionDays * DAY_MS);
    const oldestSeen = now - this.retentionDays * DAY_MS;
    let changed = false;
    for (const date of Object.keys(this.days)) {
      if (date < oldestDay) {
        delete this.days[date];
        changed = true;
      }
    }
    for (const [key, entry] of Object.entries(this.seen)) {
      if (entry.at < oldestSeen) {
        delete this.seen[key];
        changed = true;
      }
    }
    if (changed) this.dirty = true;
  }

  save() {
    if (this.readOnly || !this.dirty) return false;
    this.prune();
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: LEDGER_VERSION, days: this.days, seen: this.seen }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try {
      fs.chmodSync(this.file, 0o600);
    } catch {}
    this.dirty = false;
    this.loadedMtimeMs = this.fileMtimeMs();
    return true;
  }

  warnWriteFailure(error) {
    if (this.warned) return;
    this.warned = true;
    console.error(`历史记录写入失败: ${this.file}: ${error?.message || error}`);
  }

  claimLock(lockPath) {
    this.lockPath = lockPath;
    this.lockHeld = true;
    LOCK_OWNERS.set(lockPath, this);
    this.exitListener = () => (this.detachCurrent ? this.detachCurrent() : this.releaseLock());
    process.once('exit', this.exitListener);
  }

  acquireLock() {
    this.readOnly = false;
    const lockPath = path.resolve(`${this.file}.lock`);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    } catch (error) {
      this.warnWriteFailure(error);
      return true;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      let descriptor = null;
      try {
        descriptor = fs.openSync(lockPath, 'wx', 0o600);
        fs.writeFileSync(descriptor, `${process.pid}\n`);
        fs.closeSync(descriptor);
        descriptor = null;
        this.claimLock(lockPath);
        return true;
      } catch (error) {
        if (descriptor !== null) {
          try {
            fs.closeSync(descriptor);
          } catch {}
          try {
            fs.unlinkSync(lockPath);
          } catch {}
        }
        if (error.code !== 'EEXIST') {
          this.warnWriteFailure(error);
          return true;
        }
      }

      const localOwner = LOCK_OWNERS.get(lockPath);
      if (localOwner && localOwner !== this) {
        this.readOnly = true;
        return false;
      }
      let pid = null;
      try {
        pid = Number(fs.readFileSync(lockPath, 'utf8').trim());
      } catch {}
      if (pid === process.pid) {
        this.claimLock(lockPath);
        return true;
      }
      if (processIsAlive(pid)) {
        this.readOnly = true;
        return false;
      }
      if (attempt === 1) {
        this.readOnly = true;
        return false;
      }
      try {
        fs.unlinkSync(lockPath);
      } catch (error) {
        if (error.code !== 'ENOENT') {
          this.warnWriteFailure(error);
          this.readOnly = true;
          return false;
        }
      }
    }
    this.readOnly = true;
    return false;
  }

  releaseLock() {
    if (this.exitListener) {
      process.off('exit', this.exitListener);
      this.exitListener = null;
    }
    if (!this.lockHeld) return;
    if (LOCK_OWNERS.get(this.lockPath) === this) LOCK_OWNERS.delete(this.lockPath);
    try {
      if (Number(fs.readFileSync(this.lockPath, 'utf8').trim()) === process.pid) fs.unlinkSync(this.lockPath);
    } catch {}
    this.lockHeld = false;
    this.lockPath = null;
  }

  observeAndSave(store) {
    try {
      this.observe(store);
      this.save();
    } catch (error) {
      this.warnWriteFailure(error);
    }
  }

  attach(store, { debounceMs = 2000 } = {}) {
    this.detach();
    if (!this.acquireLock()) return () => {};
    if (!this.dirty && this.fileMtimeMs() !== this.loadedMtimeMs) this.load();
    this.observeAndSave(store);
    let timer = null;
    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        this.observeAndSave(store);
      }, debounceMs);
    };
    store.on('change', onChange);
    let detached = false;
    const detach = () => {
      if (detached) return;
      detached = true;
      clearTimeout(timer);
      store.off('change', onChange);
      this.observeAndSave(store);
      if (this.detachCurrent === detach) this.detachCurrent = null;
      this.releaseLock();
    };
    this.detachCurrent = detach;
    return detach;
  }

  detach() {
    this.detachCurrent?.();
  }

  query({ days = 30, pricing = loadPricing({}) } = {}) {
    if (this.readOnly && this.fileMtimeMs() !== this.loadedMtimeMs) this.load();
    const requestedDays = Number(days);
    const count = Math.min(this.retentionDays, Math.max(1, Number.isFinite(requestedDays) ? Math.floor(requestedDays) : 30));
    const now = this.now();
    const today = dayKey(now);
    const windowDates = localDateRange(now, count);

    const aggregate = (dates) => {
      const total = accumulator();
      const byProvider = {};
      const byModel = {};
      const daily = [];
      for (const date of dates) {
        const dateProviders = {};
        for (const [providerId, bucket] of Object.entries(dayBuckets(this.days, date))) {
          const providerAgg = accumulator();
          addBucket(providerAgg, bucket, pricing);
          dateProviders[providerId] = finish(providerAgg);
          addBucket(total, bucket, pricing);
          byProvider[providerId] ||= accumulator();
          addBucket(byProvider[providerId], bucket, pricing);
          for (const [model, usage] of Object.entries(bucket.models || {})) {
            byModel[model] ||= accumulator();
            const modelUsage = copyUsage(usage);
            byModel[model].usage = addUsage(byModel[model].usage, modelUsage);
            const estimate = estimateCost(modelUsage, model, pricing.table);
            if (estimate) {
              byModel[model].costTotal += estimate.cost;
              byModel[model].hasPriced = true;
            }
          }
        }
        const dailyAgg = accumulator();
        for (const provider of Object.values(dateProviders)) {
          dailyAgg.usage = addUsage(dailyAgg.usage, provider.usage);
          if (provider.cost !== null) {
            dailyAgg.costTotal += provider.cost;
            dailyAgg.hasPriced = true;
          }
          if (provider.acus !== null) {
            dailyAgg.acusTotal += provider.acus;
            dailyAgg.hasAcus = true;
          }
        }
        daily.push({ date, ...finish(dailyAgg), byProvider: dateProviders });
      }
      return {
        total: finish(total),
        byProvider: Object.fromEntries(Object.entries(byProvider).map(([id, value]) => [id, finish(value)])),
        byModel: Object.entries(byModel)
          .map(([model, value]) => ({
            model,
            ...finish(value),
            priced: value.hasPriced,
          }))
          .sort((a, b) => b.usage.total - a.usage.total || a.model.localeCompare(b.model)),
        daily,
      };
    };

    const window = aggregate(windowDates);
    const week = aggregate(localDateRange(now, 7)).total;
    const month = aggregate(localDateRange(now, new Date(now).getDate())).total;
    const since = Object.keys(this.days).sort()[0] || null;
    return {
      enabled: true,
      generatedAt: now,
      currency: PRICING_CURRENCY,
      pricingDate: pricing.date,
      since,
      today: aggregate([today]).total,
      week,
      month,
      days: window.daily,
      byProvider: window.byProvider,
      byModel: window.byModel,
    };
  }
}
