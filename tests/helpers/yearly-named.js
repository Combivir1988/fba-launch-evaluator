// spec 032: поиск чисел под годовыми именами в произвольном объекте (ворота SC-003b).
/** Все скалярные значения под ключами, в имени которых есть «T360». */
export function yearlyNamed(obj) {
  const hits = [];
  const walk = (o, path) => {
    if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) {
      if (/T360/i.test(k) && v !== null && v !== undefined && typeof v !== "object") hits.push(`${path}.${k}=${v}`);
      walk(v, `${path}.${k}`);
    }
  };
  walk(obj, "");
  return hits;
}
