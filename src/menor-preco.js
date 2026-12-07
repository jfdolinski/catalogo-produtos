// Ponto do mapa usado no link do Menor Preço (Nota Paraná): o parâmetro "local" é um geohash.
// Usa a cidade da empresa do usuário logado; sem empresa, fora do Paraná ou cidade não achada, fica em Curitiba (centro).
import { MUNICIPIOS_PR } from './municipios-pr.js';

export const PRICE_LOCAL_DEFAULT = '6gkzqf9vb';
const DEFAULT_CITY = 'Curitiba';

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const BY_NAME = new Map(MUNICIPIOS_PR.map(([, nome, lat, lon]) => [norm(nome), { nome, lat, lon }]));

const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
export function geohash(lat, lon, precision = 9) {
  const range = { lat: [-90, 90], lon: [-180, 180] };
  let out = '';
  let even = true;
  let bits = 0;
  let ch = 0;
  while (out.length < precision) {
    const [axis, v] = even ? ['lon', lon] : ['lat', lat];
    const mid = (range[axis][0] + range[axis][1]) / 2;
    ch <<= 1;
    if (v >= mid) { ch |= 1; range[axis][0] = mid; } else range[axis][1] = mid;
    even = !even;
    if (++bits === 5) { out += BASE32[ch]; bits = 0; ch = 0; }
  }
  return out;
}

/** { local, city }: geohash da sede do município da empresa (só Paraná) ou o padrão, Curitiba. */
export function priceLocal(city, uf) {
  const m = String(uf ?? '').trim().toUpperCase() === 'PR' ? BY_NAME.get(norm(city)) : null;
  return m ? { local: geohash(m.lat, m.lon), city: m.nome } : { local: PRICE_LOCAL_DEFAULT, city: DEFAULT_CITY };
}

// Colunas a juntar no SELECT de users (alias u) para o publicUser: nome da empresa e cidade (ponto do mapa)
export const COMPANY_CITY_COLS = `(SELECT COALESCE(NULLIF(c.nome_fantasia, ''), c.razao_social) FROM companies c WHERE c.id = u.company_id) AS company_name,
  (SELECT c.municipio FROM companies c WHERE c.id = u.company_id) AS company_city,
  (SELECT c.uf FROM companies c WHERE c.id = u.company_id) AS company_uf`;
