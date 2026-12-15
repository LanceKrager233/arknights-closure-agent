import operators from "./data/operator-catalog.json" with {type:"json"};

const byName = new Map(operators.map(op => [op.name.normalize("NFKC"), op]));
byName.set("麒麟X夜刀", byName.get("麒麟R夜刀"));
const maxPulls = 100_000;

function label(value, field) {
  if (typeof value !== "string" || !value.trim() || value.length > 160 ||
      /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw Error(field + "无效，请使用完整的小黑盒导出文件。");
  }
  return value.trim();
}

function newFlag(value, where) {
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0") return false;
  throw Error(where + "的首次获得标记无效。");
}

// Heybox uses 0–5. Also accept files converted to displayed star counts.
// Resolve one offset for the whole file, including operators newer than the catalog.
export function parseHeybox(input) {
  const rawUid = input?.info?.uid;
  const uid = typeof rawUid === "string" ? rawUid.trim() : Number.isSafeInteger(rawUid) ? String(rawUid) : "";
  if (!/^\d{1,32}$/.test(uid) || /^0+$/.test(uid))
    throw Error("小黑盒记录缺少有效的游戏 UID，请检查 info.uid。");
  const data = input.data;
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("小黑盒抽卡记录格式错误，请检查 data。");

  const records = [];
  let offset;
  for (const key of Object.keys(data)) {
    if (!/^[1-9]\d{9}$/.test(key))
      throw Error("抽卡时间无效，应为 10 位秒级时间戳。");
    const ts = Number(key);
    const batch = data[key];
    const pool = label(batch?.p, "时间戳 " + key + " 的卡池名称");
    if (!Array.isArray(batch.c) || !batch.c.length)
      throw Error("时间戳 " + key + " 缺少干员列表。");
    if (records.length + batch.c.length > maxPulls)
      throw Error("单次最多导入 100000 抽，请分批导入。");
    for (let pos = 0; pos < batch.c.length; pos++) {
      const where = "时间戳 " + key + " 第 " + (pos + 1) + " 抽";
      const tuple = batch.c[pos];
      if (!Array.isArray(tuple) || tuple.length < 3)
        throw Error(where + " 缺少干员、星级或首次获得标记。");
      const rawName = label(tuple[0], where + "的干员名称");
      const op = byName.get(rawName.normalize("NFKC"));
      const name = op?.name ?? rawName;
      const rarity = typeof tuple[1] === "string" && /^[0-6]$/.test(tuple[1]) ? Number(tuple[1]) : tuple[1];
      if (!Number.isInteger(rarity) || rarity < 0 || rarity > 6)
        throw Error(where + "的星级无效。");
      const implied = op ? op.rarity - rarity : rarity === 0 ? 1 : rarity === 6 ? 0 : undefined;
      if (implied !== undefined) {
        if (implied !== 0 && implied !== 1) throw Error(where + "的星级与干员图鉴不符。");
        if (offset !== undefined && implied !== offset)
          throw Error(where + "的星级编码与其他记录冲突，请勿混用 0–5 和 1–6 星级格式。");
        offset = implied;
      }
      records.push({ts, pos, pool, name, rarity, isNew:newFlag(tuple[2], where)});
    }
  }
  if (!records.length) throw Error("小黑盒文件中没有抽卡记录。");
  if (offset === undefined) throw Error("无法判断星级编码，请导入包含图鉴中已知干员的完整记录。");
  if (offset) for (const record of records) record.rarity += offset;
  records.sort((a,b) => a.ts - b.ts || a.pos - b.pos);
  return {uid, records};
}
