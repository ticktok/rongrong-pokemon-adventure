import species from './gen1/species.json';
import evolutions from './gen1/evolutions.json';
import regions from './gen1/regions.json';
import encounters from './gen1/encounters.json';
import type {Species,Evolution,Region} from '../src/game/types';
export interface GenerationPack {
  id:string;name:string;collectionLabel:string;badgeImages:Record<string,string>;version:number;ruleset:string;starterIds:number[];
  species:Species[];evolutions:Evolution[];regions:Region[];encounters:Record<string,number[]>;
  npcGifts:{npcId:string;speciesId:number;badges:number;level:number}[];
}
// New generations append a pack here. Existing national IDs, region IDs and encounter pools stay unchanged.
export const PACKS:GenerationPack[]=[{id:'gen1',name:'关都篇',collectionLabel:'第一世代 · 关都',badgeImages:{'home-meadow':'boulder','blue-river':'cascade','sunny-harbor':'thunder','leaf-garden':'rainbow','mist-forest':'soul','star-city':'marsh','ember-island':'volcano','evergreen-valley':'earth'},version:1,ruleset:'family-v1',starterIds:[1,4,7,25],species:species as Species[],evolutions,regions,encounters,npcGifts:[{npcId:'family-mum',speciesId:134,badges:4,level:18},{npcId:'family-grandpa',speciesId:135,badges:6,level:25},{npcId:'family-nana',speciesId:136,badges:8,level:35}]}];
export const REGIONS=PACKS.flatMap(pack=>pack.regions);
export const ALL_SPECIES=PACKS.flatMap(pack=>pack.species);
export const ALL_EVOLUTIONS=PACKS.flatMap(pack=>pack.evolutions);
export const STARTERS=PACKS[0].starterIds;
export const NPC_GIFTS=PACKS.flatMap(pack=>pack.npcGifts);
export function encountersFor(regionId:string):number[]{return PACKS.find(pack=>Object.hasOwn(pack.encounters,regionId))?.encounters[regionId]??[];}

export function wildEncounterOptions(regionId:string,caught:readonly number[],seenToday:readonly number[]=[]){
  const pack=PACKS.find(pack=>Object.hasOwn(pack.encounters,regionId));
  if(!pack)return {candidates:[],reason:'这里没有野生宝可梦'};
  const owned=new Set(caught);
  const complete=Object.values(pack.encounters).every(pool=>pool.every(id=>owned.has(id)));
  const local=pack.encounters[regionId];
  const eligible=complete?local:local.filter(id=>!owned.has(id));
  const candidates=eligible.filter(id=>!seenToday.includes(id));
  let reason='';
  if(!eligible.length)reason='这里的野生宝可梦已经收齐啦';
  else if(!candidates.length)reason=complete?'这片草丛的宝可梦今天都见过啦':'这里还没收集的宝可梦今天都见过啦，明天再来吧';
  return {candidates,reason};
}
