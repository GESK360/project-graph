// Several conversations can read different scopes of one open project before either submits an edit.
export class ReadTickets {
  private pending = new WeakMap<object, { id: string; signature: string; expires: number }[]>();

  issue(owner: object, signature: string) {
    const now = Date.now();
    const active = (this.pending.get(owner) ?? []).filter((entry) => entry.expires > now);
    const current = active.find((entry) => entry.signature === signature);
    const id = current?.id ?? crypto.randomUUID().slice(0, 12);
    const others = active.filter((entry) => entry !== current).slice(0, 7);
    this.pending.set(owner, [{ id, signature, expires: now + 120000 }, ...others]);
    return id;
  }

  check(owner: object, id: string | undefined, signature: string, retry: string) {
    const ticket = this.pending.get(owner)?.find((entry) => entry.id === id);
    if (!ticket || ticket.expires <= Date.now()) throw new Error("编号无效、已使用或已过期。" + retry);
    if (ticket.signature !== signature) throw new Error("数据或操作范围与读取时不一致。" + retry);
  }

  consume(owner: object, id: string | undefined) {
    const entries = this.pending.get(owner);
    if (entries) this.pending.set(owner, entries.filter((entry) => entry.id !== id));
  }
}
