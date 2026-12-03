import { Verdict } from './guard';

/**
 * Classifies an Elasticsearch REST call. Read endpoints are allowed on read-only
 * connections even when sent as POST (_search, _count, ...). Anything that deletes
 * data, closes indices or changes cluster-wide settings needs typed confirmation.
 */
const READ_POST = /(^|\/)(_search|_msearch|_count|_mget|_explain|_field_caps|_validate\/query|_analyze|_search\/template|_msearch\/template|_rank_eval|_termvectors|_mtermvectors|_sql|_eql\/search|_pit|_async_search)(\/|$|\?)/;

export function checkEs(method: string, rawPath: string, body?: string): Verdict {
  const m = method.toUpperCase();
  const path = ('/' + rawPath.trim().replace(/^\/+/, '')).split('?')[0];
  const segs = path.split('/').filter(Boolean);
  if (m === 'GET' || m === 'HEAD') return { write: false, danger: false };
  if (m === 'POST' && READ_POST.test(path)) {
    // _sql can only read; _pit/_async_search create server-side state but don't change data.
    return { write: false, danger: false };
  }
  if (m === 'DELETE') {
    if (segs.length === 0) return { write: true, danger: true, reason: 'DELETE / 无效且危险' };
    const target = segs[0];
    if (/^(_all|\*)$/.test(target) || /[*,]/.test(target)) return { write: true, danger: true, reason: `批量删除索引 ${target}` };
    if (segs.length === 1 && !target.startsWith('_')) return { write: true, danger: true, reason: `删除索引 ${target}，数据不可恢复` };
    if (segs[1] === '_doc' || segs[1] === '_alias' || segs[1] === '_aliases') return { write: true, danger: false, reason: '删除文档或别名' };
    if (target === '_snapshot' || target === '_template' || target === '_index_template' || target === '_ilm' || target === '_ingest') return { write: true, danger: true, reason: `删除 ${target} 配置` };
    return { write: true, danger: true, reason: `DELETE ${path}` };
  }
  if (/\/_delete_by_query(\/|$)/.test(path)) return { write: true, danger: true, reason: '_delete_by_query 按条件批量删除文档' };
  if (/\/_update_by_query(\/|$)/.test(path)) return { write: true, danger: true, reason: '_update_by_query 按条件批量修改文档' };
  if (/\/_close(\/|$)/.test(path)) return { write: true, danger: true, reason: '关闭索引后无法读写' };
  if (/\/_(shrink|split|clone|forcemerge)(\/|$)/.test(path)) return { write: true, danger: true, reason: `${segs.find((s) => /^_(shrink|split|clone|forcemerge)$/.test(s))} 会占用大量资源` };
  if (segs[0] === '_cluster' && segs[1] === 'settings') return { write: true, danger: true, reason: '修改集群级设置，影响所有索引' };
  if (segs[0] === '_cluster' && segs[1] === 'reroute') return { write: true, danger: true, reason: '手动迁移分片' };
  if (segs[0] === '_snapshot' && /_restore/.test(path)) return { write: true, danger: true, reason: '从快照恢复会覆盖同名索引' };
  if (/\/_settings(\/|$)/.test(path) && body && /number_of_replicas"\s*:\s*0|"index\.blocks\.|read_only/.test(body)) return { write: true, danger: true, reason: '修改副本数为 0 或设置只读块' };
  return { write: true, danger: false, reason: `${m} ${path} 会修改数据` };
}
