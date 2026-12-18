import { pick } from '../core/rng';

const FIRST = [
  '楓', '青', '白', '松', '晴', '霧', '月', '星', '杉', '柚', '桐', '雲', '鹿', '橘',
  '茶', '蘆', '栗', '綠', '汐', '藍', '若', '竹', '荻', '鈴', '梅', '琥', '朝', '夕',
  '銀', '蓮', '櫻', '苔', '燕', '鷺', '虹', '泉',
];
const SECOND = [
  '原', '浦', '澤', '岡', '谷', '濱', '田', '坂', '森', '島', '野', '川', '瀨', '灣',
  '嶺', '丘', '崎', '津', '里', '台',
];

export function makeTownName(rng: () => number, used: Set<string>): string {
  for (let i = 0; i < 40; i++) {
    const name = pick(rng, FIRST) + pick(rng, SECOND);
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
  }
  const fallback = `新${used.size + 1}號町`;
  used.add(fallback);
  return fallback;
}

const TRAIN_NAMES = [
  '晨曦號', '銀河號', '海風號', '松鼠號', '橘子號', '薄荷號', '星塵號', '燕子號',
  '小熊號', '彩虹號', '麥穗號', '藍鯨號', '螢火號', '雲雀號', '紅豆號', '琥珀號',
];

export function makeTrainName(index: number): string {
  const base = TRAIN_NAMES[index % TRAIN_NAMES.length];
  const round = Math.floor(index / TRAIN_NAMES.length);
  return round === 0 ? base : `${base}${round + 1}`;
}
