import type { World } from './world';

export interface Goal {
  id: string;
  title: string;
  hint: string;
  reward: number;
  check: (w: World) => boolean;
}

/** 依序解鎖的引導任務：前三項教會基本操作，之後逐步引向橋、隧道與大城市。 */
export const GOALS: Goal[] = [
  {
    id: 'first-track',
    title: '鋪下第一段鐵軌',
    hint: '選「鋪軌」，在地面點一下當起點，再點終點。',
    reward: 150,
    check: (w) => w.net.edges().length >= 3,
  },
  {
    id: 'two-stations',
    title: '在城鎮旁蓋兩座車站',
    hint: '選「車站」，點在鐵軌上；離城鎮兩格內才有旅客。',
    reward: 200,
    check: (w) => [...w.stations.values()].filter((s) => s.towns.length > 0).length >= 2,
  },
  {
    id: 'first-train',
    title: '派出第一班列車',
    hint: '選「列車」，點一座車站發車。列車會在可達的車站之間往返。',
    reward: 300,
    check: (w) => w.trains.length >= 1,
  },
  {
    id: 'passengers-100',
    title: '載運 100 位旅客',
    hint: '車站人越多，每班車賺得越多。',
    reward: 400,
    check: (w) => w.stats.passengers >= 100,
  },
  {
    id: 'three-towns',
    title: '用鐵路連結三座城鎮',
    hint: '有列車停靠的城鎮會持續成長。',
    reward: 600,
    check: (w) => w.connectedTownCount() >= 3,
  },
  {
    id: 'bridge',
    title: '建造一座跨海大橋',
    hint: '鐵軌可以直接拉過淺海或深海，會自動架橋。',
    reward: 500,
    check: (w) => w.net.tiles().some((t) => w.geo.kind(t) === 'bridge'),
  },
  {
    id: 'tunnel',
    title: '開鑿一條山岳隧道',
    hint: '把鐵軌拉向灰色岩山或雪峰，會自動挖隧道。',
    reward: 500,
    check: (w) => w.net.tiles().some((t) => w.geo.kind(t) === 'tunnel'),
  },
  {
    id: 'city',
    title: '讓一座城鎮升格為「市」',
    hint: '人口 2,600 以上就是市，會出現公寓大樓。',
    reward: 800,
    check: (w) => w.towns.some((t) => t.pop >= 2600),
  },
  {
    id: 'five-trains',
    title: '同時營運 5 列火車',
    hint: '累計載客 1,500 人次會解鎖電聯車。',
    reward: 800,
    check: (w) => w.trains.length >= 5,
  },
  {
    id: 'pop-20k',
    title: '星球總人口達到 20,000',
    hint: '把所有城鎮都連進路網吧。',
    reward: 2000,
    check: (w) => w.population >= 20000,
  },
];
