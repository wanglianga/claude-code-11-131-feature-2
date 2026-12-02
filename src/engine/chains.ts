// 车辆连接图：无环有序链。每列有固定两端与完整占格序列。
import { Link, Vehicle } from './types';

export interface Chain {
  /** 有序车辆 id，约定：含唯一机车时以机车端为首；否则以最小 id 端为首 */
  ids: string[];
  vehicles: Vehicle[];
  loco: Vehicle | null;
  /** 该链涉及的连接 id（按链序） */
  linkIds: string[];
}

export interface ChainGraph {
  chains: Chain[];
  chainOf: Map<string, Chain>;
  neighbors: Map<string, string[]>; // vehicleId -> adjacent vehicleIds
  linkBetween: Map<string, Link>; // "a||b" -> link
}

export function pairKey(a: string, b: string): string {
  return a < b ? `${a}||${b}` : `${b}||${a}`;
}

export function buildChainGraph(vehicles: Vehicle[], links: Link[]): ChainGraph {
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  const neighbors = new Map<string, string[]>();
  const linkBetween = new Map<string, Link>();
  for (const v of vehicles) neighbors.set(v.id, []);
  for (const lk of links) {
    if (!byId.has(lk.a) || !byId.has(lk.b)) continue; // 悬空连接忽略（数据修复）
    neighbors.get(lk.a)!.push(lk.b);
    neighbors.get(lk.b)!.push(lk.a);
    linkBetween.set(pairKey(lk.a, lk.b), lk);
  }

  const visited = new Set<string>();
  const chains: Chain[] = [];
  const chainOf = new Map<string, Chain>();

  for (const v of vehicles) {
    if (visited.has(v.id)) continue;
    // 遍历整个连通分量
    const comp: string[] = [];
    const stack = [v.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      comp.push(id);
      for (const nb of neighbors.get(id) ?? []) {
        if (!visited.has(nb)) stack.push(nb);
      }
    }

    const locos = comp.map((id) => byId.get(id)!).filter((x) => x.kind === 'loco');
    // 找端点（度数 <=1）；环或异常数据时回退到分量内最小 id
    const endpoints = comp.filter((id) => (neighbors.get(id) ?? []).length <= 1);
    let start: string;
    if (locos.length === 1) {
      start = locos[0].id; // 规则保证机车必为端点；异常数据下也以机车为起点走链
    } else if (endpoints.length > 0) {
      start = [...endpoints].sort()[0];
    } else {
      start = [...comp].sort()[0];
    }

    // 沿连接走出有序序列
    const ids: string[] = [];
    const linkIds: string[] = [];
    let prev: string | null = null;
    let cur: string | null = start;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      ids.push(cur);
      const nbs: string[] = (neighbors.get(cur) ?? []).filter((n: string) => n !== prev);
      let next: string | null = null;
      if (nbs.length === 1) next = nbs[0];
      else if (nbs.length > 1) {
        // 度数异常（不应发生）：选择尚未访问的最小 id，保证序列完整
        next = [...nbs].filter((n) => !seen.has(n)).sort()[0] ?? null;
      }
      if (next) {
        const lk = linkBetween.get(pairKey(cur, next));
        if (lk) linkIds.push(lk.id);
      }
      prev = cur;
      cur = next;
    }
    // 保险：若遍历因异常漏掉分量节点，追加剩余（不会在合法数据中发生）
    for (const id of comp) if (!seen.has(id)) ids.push(id);

    const chain: Chain = {
      ids,
      vehicles: ids.map((id) => byId.get(id)!),
      loco: locos.length === 1 ? locos[0] : null,
      linkIds,
    };
    chains.push(chain);
    for (const id of ids) chainOf.set(id, chain);
  }

  return { chains, chainOf, neighbors, linkBetween };
}

/** 车串的可读序列，如 “机车L1 → 红R1 → 蓝B1 → 绿G1” */
export function chainLabel(chain: Chain): string {
  return chain.vehicles
    .map((v) => `${v.kind === 'loco' ? '机车' : '货车'}${v.label}`)
    .join(' → ');
}
