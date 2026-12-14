export type ListSelection<T> = { selected: ReadonlySet<T>; anchor?: T };
export type SelectionModifiers = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

export function selectListItem<T>(
  order: readonly T[],
  current: ListSelection<T> | undefined,
  item: T,
  modifiers: SelectionModifiers = {},
): ListSelection<T> {
  const anchor = current?.anchor;
  if (anchor !== undefined && order.includes(anchor)) {
    if (modifiers.shiftKey) {
      const start = order.indexOf(anchor);
      const end = order.indexOf(item);
      return { selected: new Set(order.slice(Math.min(start, end), Math.max(start, end) + 1)), anchor };
    }
    if (modifiers.ctrlKey || modifiers.metaKey) {
      const selected = new Set(order.filter((value) => current?.selected.has(value)));
      if (selected.has(item)) selected.delete(item);
      else selected.add(item);
      return { selected, anchor: item };
    }
  }
  return { selected: new Set([item]), anchor: item };
}

// gap 是移除选中项前的间隙编号，0 在第一项之前，length 在最后一项之后。
export function insertAtGap<T>(order: readonly T[], selected: ReadonlySet<T>, gap: number) {
  if (!Number.isInteger(gap) || gap < 0 || gap > order.length || !selected.size) return;
  const before: T[] = [],
    moving: T[] = [],
    after: T[] = [];
  order.forEach((item, index) => {
    if (selected.has(item)) moving.push(item);
    else if (index < gap) before.push(item);
    else after.push(item);
  });
  const next = [...before, ...moving, ...after];
  return next.some((item, index) => item !== order[index]) ? next : undefined;
}
