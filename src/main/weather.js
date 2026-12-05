'use strict';
// Weather from Open-Meteo (free, no API key).

const CODES = {
  0: 'clear sky', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'foggy', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'light showers', 81: 'showers', 82: 'violent showers',
  85: 'snow showers', 86: 'heavy snow showers', 95: 'thunderstorms', 96: 'thunderstorms with hail', 99: 'thunderstorms with hail'
};

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`weather service returned ${res.status}`);
  return res.json();
}

async function geocode(city) {
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(city)}`);
  const r = j.results && j.results[0];
  if (!r) throw new Error(`I couldn't find a place called "${city}".`);
  return { name: [r.name, r.country].filter(Boolean).join(', '), lat: r.latitude, lon: r.longitude };
}

async function forecast(loc) {
  const j = await getJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
      '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m' +
      '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=auto&forecast_days=2'
  );
  const c = j.current || {};
  const d = j.daily || {};
  return {
    place: loc.name,
    tempC: Math.round(c.temperature_2m),
    feelsLikeC: Math.round(c.apparent_temperature),
    condition: CODES[c.weather_code] || 'unknown',
    humidity: c.relative_humidity_2m,
    windKmh: Math.round(c.wind_speed_10m),
    todayHighC: d.temperature_2m_max ? Math.round(d.temperature_2m_max[0]) : null,
    todayLowC: d.temperature_2m_min ? Math.round(d.temperature_2m_min[0]) : null,
    rainChanceToday: d.precipitation_probability_max ? d.precipitation_probability_max[0] : null,
    tomorrow: d.weather_code && d.weather_code[1] != null
      ? { condition: CODES[d.weather_code[1]] || 'unknown', highC: Math.round(d.temperature_2m_max[1]), lowC: Math.round(d.temperature_2m_min[1]) }
      : null
  };
}

module.exports = { geocode, forecast, CODES };
