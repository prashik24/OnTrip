import { GoogleGenAI } from "@google/genai";

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
    })
  : null;

const OPENWEATHER_API_KEY = process.env.OPENWEATHER_API_KEY;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const YOUR_SITE_URL = process.env.YOUR_SITE_URL || "";
const YOUR_SITE_NAME = process.env.YOUR_SITE_NAME || "OnTrip AI Planner";

const GEMINI_MODELS = [
  "gemini-flash-latest",
  "gemini-3.8-flash",
  "gemini-3.5-flash",
  "gemini-flash-lite-latest",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash",
];

const OPENROUTER_MODELS = [
  "google/gemini-2.0-flash-exp:free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "mistralai/mistral-small-3.1-24b-instruct:free",
];

const geocodeCache = new Map();

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function num(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, options = {}, retries = 3, retryDelay = 1500) {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, options);

      if (response.ok) {
        return await response.json();
      }

      const text = await response.text();

      if (response.status === 429 && attempt < retries) {
        await sleep(retryDelay * (attempt + 1));
        continue;
      }

      throw new Error(`Request failed ${response.status}: ${text}`);
    } catch (error) {
      lastError = error;

      if (attempt < retries) {
        await sleep(retryDelay * (attempt + 1));
        continue;
      }
    }
  }

  throw lastError || new Error("Request failed");
}

function extractJson(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    const match = String(text || "").match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function generateWithGeminiText(prompt) {
  if (!ai) {
    throw new Error("Gemini API key missing");
  }

  let lastError = null;
  for (const model of GEMINI_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
      });
      if (response && response.text) {
        return response.text;
      }
    } catch (err) {
      lastError = err;
      console.warn(`Gemini model ${model} failed, trying next model:`, err.message);
    }
  }

  throw lastError || new Error("All Gemini models failed");
}

async function generateWithGeminiJson(prompt) {
  if (!ai) {
    throw new Error("Gemini API key missing");
  }

  let lastError = null;
  for (const model of GEMINI_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
        },
      });

      const text = response.text || "{}";
      const parsed = extractJson(text, null);

      if (parsed) {
        return parsed;
      }
    } catch (err) {
      lastError = err;
      console.warn(`Gemini JSON model ${model} failed, trying next model:`, err.message);
    }
  }

  throw lastError || new Error("All Gemini JSON models failed");
}

async function generateWithOpenRouterText(prompt) {
  if (!OPENROUTER_API_KEY) {
    throw new Error("OpenRouter API key missing");
  }

  let lastError = null;

  for (const model of OPENROUTER_MODELS) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENROUTER_API_KEY}`,
          "Content-Type": "application/json",
          "HTTP-Referer": YOUR_SITE_URL,
          "X-Title": YOUR_SITE_NAME,
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "user",
              content: prompt,
            },
          ],
          temperature: 0.4,
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`OpenRouter ${model} failed: ${response.status} ${text}`);
      }

      const data = await response.json();
      const content =
        data?.choices?.[0]?.message?.content ||
        data?.choices?.[0]?.text ||
        "";

      if (!content) {
        throw new Error(`OpenRouter ${model} returned empty response`);
      }

      return content;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("All OpenRouter models failed");
}

async function generateWithOpenRouterJson(prompt) {
  const text = await generateWithOpenRouterText(prompt);
  const parsed = extractJson(text, null);

  if (!parsed) {
    throw new Error("OpenRouter returned invalid JSON");
  }

  return parsed;
}

async function generateJsonWithFallback(prompt, localFallback = null) {
  try {
    return await generateWithGeminiJson(prompt);
  } catch (geminiError) {
    console.error("Gemini JSON failed:", geminiError.message);

    try {
      return await generateWithOpenRouterJson(prompt);
    } catch (openRouterError) {
      console.error("OpenRouter JSON failed:", openRouterError.message);
      return localFallback;
    }
  }
}

async function generateTextWithFallback(prompt, localFallbackText = "") {
  try {
    return await generateWithGeminiText(prompt);
  } catch (geminiError) {
    console.error("Gemini text failed:", geminiError.message);

    try {
      return await generateWithOpenRouterText(prompt);
    } catch (openRouterError) {
      console.error("OpenRouter text failed:", openRouterError.message);
      return localFallbackText;
    }
  }
}

async function geocodeLocation(query) {
  if (!query) return null;

  const cacheKey = String(query).trim().toLowerCase();
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey);
  }

  await sleep(1200);

  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(
    query
  )}`;

  try {
    const data = await fetchJson(
      url,
      {
        headers: {
          "User-Agent": "ontrip-ai-planner/1.0",
          "Accept-Language": "en",
        },
      },
      3,
      2000
    );

    const item = data?.[0];
    if (!item) {
      geocodeCache.set(cacheKey, null);
      return null;
    }

    const result = {
      name: item.display_name || query,
      lat: Number(item.lat),
      lon: Number(item.lon),
    };

    geocodeCache.set(cacheKey, result);
    return result;
  } catch (error) {
    console.error(`geocodeLocation failed for "${query}":`, error.message);
    geocodeCache.set(cacheKey, null);
    return null;
  }
}

async function getWeather(lat, lon) {
  if (!OPENWEATHER_API_KEY || lat == null || lon == null) return null;

  try {
    const currentUrl =
      `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}` +
      `&appid=${OPENWEATHER_API_KEY}&units=metric`;

    const forecastUrl =
      `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}` +
      `&appid=${OPENWEATHER_API_KEY}&units=metric`;

    const [currentData, forecastData] = await Promise.all([
      fetchJson(currentUrl),
      fetchJson(forecastUrl),
    ]);

    return {
      current: {
        temp: currentData?.main?.temp ?? null,
        feelsLike: currentData?.main?.feels_like ?? null,
        humidity: currentData?.main?.humidity ?? null,
        windSpeed: currentData?.wind?.speed ?? null,
        description: currentData?.weather?.[0]?.description || "",
        main: currentData?.weather?.[0]?.main || "",
      },
      hourly: safeArray(forecastData?.list)
        .slice(0, 8)
        .map((item) => ({
          dt: item?.dt ?? null,
          temp: item?.main?.temp ?? null,
          description: item?.weather?.[0]?.description || "",
          main: item?.weather?.[0]?.main || "",
        })),
      daily: buildDailyFromForecastList(forecastData?.list || []),
    };
  } catch (error) {
    console.error("getWeather error:", error.message);
    return null;
  }
}

function buildDailyFromForecastList(list = []) {
  const grouped = {};

  for (const item of list) {
    const date = item?.dt_txt?.split(" ")?.[0];
    if (!date) continue;

    if (!grouped[date]) {
      grouped[date] = {
        dt: item?.dt ?? null,
        min: Infinity,
        max: -Infinity,
        description: item?.weather?.[0]?.description || "",
        main: item?.weather?.[0]?.main || "",
      };
    }

    const tempMin = item?.main?.temp_min;
    const tempMax = item?.main?.temp_max;

    if (typeof tempMin === "number") {
      grouped[date].min = Math.min(grouped[date].min, tempMin);
    }

    if (typeof tempMax === "number") {
      grouped[date].max = Math.max(grouped[date].max, tempMax);
    }
  }

  return Object.values(grouped)
    .slice(0, 5)
    .map((day) => ({
      dt: day.dt,
      min: Number.isFinite(day.min) ? day.min : null,
      max: Number.isFinite(day.max) ? day.max : null,
      description: day.description,
      main: day.main,
    }));
}

function weatherSuitabilityLabel(description = "") {
  const text = String(description).toLowerCase();
  if (text.includes("rain") || text.includes("storm")) {
    return "Carry umbrella and keep indoor backup";
  }
  if (text.includes("fog")) {
    return "Start later in the morning if visibility is low";
  }
  if (text.includes("clear")) {
    return "Good for outdoor sightseeing";
  }
  if (text.includes("cloud")) {
    return "Comfortable for outdoor visits";
  }
  return "Check local conditions before long outdoor visits";
}

function estimatePlaceCostINR(placeName = "", type = "") {
  const text = `${placeName} ${type}`.toLowerCase();

  if (text.includes("fort") || text.includes("palace") || text.includes("museum")) {
    return { entryFee: 150, foodAndLocalTravel: 350, total: 500 };
  }
  if (text.includes("temple") || text.includes("ghat") || text.includes("church")) {
    return { entryFee: 0, foodAndLocalTravel: 250, total: 250 };
  }
  if (text.includes("garden") || text.includes("park") || text.includes("lake")) {
    return { entryFee: 80, foodAndLocalTravel: 300, total: 380 };
  }

  return { entryFee: 100, foodAndLocalTravel: 300, total: 400 };
}

function estimateCrowdLabel(index = 0) {
  if (index <= 1) return "High";
  if (index <= 3) return "Moderate";
  return "Low to Moderate";
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) ** 2;

  return 2 * R * Math.asin(Math.sqrt(a));
}

function formatDistance(km = 0) {
  return `${km.toFixed(km >= 10 ? 0 : 1)} km`;
}

function formatDurationFromKm(distanceKm = 0, avgSpeedKmH = 28) {
  if (!distanceKm) return "0 min";
  const totalHours = distanceKm / avgSpeedKmH;
  const hrs = Math.floor(totalHours);
  const mins = Math.round((totalHours - hrs) * 60);

  if (hrs <= 0) return `${mins} min`;
  if (mins === 0) return `${hrs} hr`;
  return `${hrs} hr ${mins} min`;
}

function optimizePlaceOrder(startPoint, places) {
  if (!places.length) return places;

  const validPlaces = places.filter(
    (place) =>
      place &&
      place.lat != null &&
      place.lon != null &&
      Number.isFinite(Number(place.lat)) &&
      Number.isFinite(Number(place.lon))
  );

  if (!validPlaces.length) return [];

  const remaining = [...validPlaces];
  const ordered = [];

  const validStartPoint =
    startPoint &&
    startPoint.lat != null &&
    startPoint.lon != null &&
    Number.isFinite(Number(startPoint.lat)) &&
    Number.isFinite(Number(startPoint.lon))
      ? startPoint
      : remaining[0];

  let current = validStartPoint;

  while (remaining.length) {
    let bestIndex = 0;
    let bestDistance = Infinity;

    remaining.forEach((place, index) => {
      const d = haversineKm(
        Number(current.lat),
        Number(current.lon),
        Number(place.lat),
        Number(place.lon)
      );
      if (d < bestDistance) {
        bestDistance = d;
        bestIndex = index;
      }
    });

    const next = remaining.splice(bestIndex, 1)[0];
    ordered.push(next);
    current = next;
  }

  return ordered.map((place, index) => {
    const prev = index === 0 ? validStartPoint : ordered[index - 1];
    const legKm = prev
      ? haversineKm(
          Number(prev.lat),
          Number(prev.lon),
          Number(place.lat),
          Number(place.lon)
        )
      : 0;

    return {
      ...place,
      order: index + 1,
      fromPreviousDistanceKm: Number(legKm.toFixed(1)),
      fromPreviousDistanceText: formatDistance(legKm),
      fromPreviousDurationText: formatDurationFromKm(legKm),
    };
  });
}

const CURATED_REAL_DESTINATIONS = {
  goa: [
    { name: "Baga Beach", reason: "Famous for nightlife, water sports, and beach shacks", category: "Beach", exploreTimeText: "2 to 3 hours" },
    { name: "Fort Aguada", reason: "17th-century Portuguese fortress and lighthouse overlooking the sea", category: "Historic Fort", exploreTimeText: "1.5 to 2 hours" },
    { name: "Basilica of Bom Jesus", reason: "UNESCO World Heritage site with historic Baroque architecture", category: "Heritage & Culture", exploreTimeText: "1 to 1.5 hours" },
    { name: "Dudhsagar Falls", reason: "Four-tiered majestic waterfall in the lush Western Ghats", category: "Nature & Adventure", exploreTimeText: "3 to 4 hours" },
    { name: "Fontainhas Latin Quarter", reason: "Vibrant colonial Portuguese streets, art galleries, and cafes", category: "Culture & Walk", exploreTimeText: "1.5 to 2 hours" },
    { name: "Anjuna Beach & Flea Market", reason: "Bohemian vibes, rocky coastline, and iconic seaside cafes", category: "Beach & Sunset", exploreTimeText: "2 hours" }
  ],
  jaipur: [
    { name: "Amber Fort", reason: "Grand hilltop palace with ornate Sheesh Mahal courtyards", category: "Historic Fort", exploreTimeText: "2.5 to 3 hours" },
    { name: "Hawa Mahal", reason: "Iconic Palace of Winds with 953 honeycombed pink sandstone windows", category: "Heritage Landmark", exploreTimeText: "1 to 1.5 hours" },
    { name: "City Palace", reason: "Royal palace museum showcasing royal Rajput history and textiles", category: "Palace", exploreTimeText: "2 hours" },
    { name: "Jantar Mantar", reason: "UNESCO astronomical observatory with world's largest stone sundial", category: "Science & Heritage", exploreTimeText: "1 hour" },
    { name: "Nahargarh Fort", reason: "Perched on the Aravalli hills with stunning panoramic city views", category: "Sunset Point", exploreTimeText: "1.5 to 2 hours" },
    { name: "Jal Mahal", reason: "Serene marble palace floating gracefully in Man Sagar Lake", category: "Sightseeing", exploreTimeText: "1 hour" }
  ],
  delhi: [
    { name: "India Gate", reason: "Iconic war memorial and vibrant central national boulevard", category: "Memorial", exploreTimeText: "1 to 1.5 hours" },
    { name: "Qutub Minar", reason: "UNESCO World Heritage minaret of red sandstone built in 1192", category: "Heritage Monument", exploreTimeText: "1.5 to 2 hours" },
    { name: "Red Fort", reason: "Historic Mughal fortress in Old Delhi with grand ramparts and halls", category: "Historic Fort", exploreTimeText: "2 hours" },
    { name: "Humayun's Tomb", reason: "Splendid Persian-style Mughal garden tomb, precursor to Taj Mahal", category: "UNESCO Heritage", exploreTimeText: "1.5 hours" },
    { name: "Lotus Temple", reason: "Flower-like Bahai House of Worship open to all faiths for peaceful contemplation", category: "Spiritual", exploreTimeText: "1 hour" },
    { name: "Chandni Chowk", reason: "Historic bustling market famous for street food, parathas, and spices", category: "Culture & Food", exploreTimeText: "2 hours" }
  ],
  mumbai: [
    { name: "Gateway of India", reason: "Iconic 20th-century basalt arch monument overlooking Mumbai Harbour", category: "Landmark", exploreTimeText: "1 to 1.5 hours" },
    { name: "Marine Drive", reason: "Famous Queen's Necklace promenade alongside the Arabian Sea", category: "Coastal Promenade", exploreTimeText: "1 to 2 hours" },
    { name: "Elephanta Caves", reason: "UNESCO rock-cut cave temples dedicated to Shiva on Elephanta Island", category: "Heritage & Cave", exploreTimeText: "3 to 4 hours" },
    { name: "Chhatrapati Shivaji Maharaj Terminus", reason: "Victorian Gothic UNESCO railway architectural masterpiece", category: "Architecture", exploreTimeText: "1 hour" },
    { name: "Bandra Bandstand", reason: "Scenic seaside walkway with Bandra Fort and city skyline views", category: "Walk & Sightseeing", exploreTimeText: "1.5 hours" },
    { name: "Juhu Beach", reason: "Popular beach famous for Mumbai street food like Pav Bhaji and Bhel Puri", category: "Beach & Food", exploreTimeText: "2 hours" }
  ],
  manali: [
    { name: "Solang Valley", reason: "Adventure hub for paragliding, zorbing, skiing, and snow activities", category: "Adventure & Snow", exploreTimeText: "3 to 4 hours" },
    { name: "Rohtang Pass", reason: "High-altitude mountain pass offering breathtaking Himalayan snowscapes", category: "Mountain Pass", exploreTimeText: "4 to 5 hours" },
    { name: "Hadimba Devi Temple", reason: "Ancient pagoda-style wooden temple nestled inside cedar forests", category: "Spiritual & Nature", exploreTimeText: "1 to 1.5 hours" },
    { name: "Old Manali", reason: "Quaint village with wooden cottages, live-music cafes, and apple orchards", category: "Culture & Cafes", exploreTimeText: "2 hours" },
    { name: "Jogini Waterfall", reason: "Scenic trek leading to a cascading mountain waterfall near Vashisht", category: "Trekking & Nature", exploreTimeText: "2.5 hours" },
    { name: "Vashisht Hot Springs", reason: "Natural sulfur hot water springs with therapeutic minerals", category: "Wellness", exploreTimeText: "1 hour" }
  ],
  agra: [
    { name: "Taj Mahal", reason: "World wonder and symbol of eternal love built of pure white marble", category: "World Wonder", exploreTimeText: "2.5 to 3 hours" },
    { name: "Agra Fort", reason: "Massive 16th-century Mughal red sandstone fortress on Yamuna river", category: "UNESCO Fort", exploreTimeText: "2 hours" },
    { name: "Fatehpur Sikri", reason: "Preserved ghost city of red sandstone with Buland Darwaza", category: "Historic Capital", exploreTimeText: "3 hours" },
    { name: "Mehtab Bagh", reason: "Charbagh garden complex offering magical reflection views of Taj Mahal", category: "Sunset Garden", exploreTimeText: "1.5 hours" },
    { name: "Itmad-ud-Daulah", reason: "Delicate jewel-box marble tomb often called the Baby Taj", category: "Heritage Tomb", exploreTimeText: "1 hour" },
    { name: "Kinari Bazaar", reason: "Old city bazaar famous for leather goods, Agra petha, and handicrafts", category: "Local Shopping", exploreTimeText: "1.5 hours" }
  ],
  varanasi: [
    { name: "Kashi Vishwanath Temple", reason: "One of the twelve sacred Jyotirlingas of Lord Shiva", category: "Spiritual", exploreTimeText: "1.5 to 2 hours" },
    { name: "Dashashwamedh Ghat", reason: "Main ghat renowned for the grand evening Ganga Aarti ceremony", category: "Ghat & Aarti", exploreTimeText: "2 hours" },
    { name: "Assi Ghat", reason: "Peaceful southernmost ghat famous for Subah-e-Banaras sunrise rituals", category: "Spiritual & Sunrise", exploreTimeText: "1.5 hours" },
    { name: "Manikarnika Ghat", reason: "Sacred eternal flame cremation ghat reflecting life's cycle", category: "Heritage & Ghat", exploreTimeText: "1 hour" },
    { name: "Sarnath", reason: "Where Gautama Buddha gave his first sermon after enlightenment", category: "Buddhist Heritage", exploreTimeText: "2.5 hours" },
    { name: "Ramnagar Fort", reason: "18th-century cream-colored sandstone fort across the Ganges", category: "Fort & Museum", exploreTimeText: "1.5 hours" }
  ],
  udaipur: [
    { name: "City Palace Udaipur", reason: "Largest palace complex in Rajasthan overlooking Lake Pichola", category: "Royal Palace", exploreTimeText: "2.5 to 3 hours" },
    { name: "Lake Pichola Boat Ride", reason: "Scenic boat cruise passing Lake Palace and Jag Mandir island", category: "Lake & Boat Cruise", exploreTimeText: "1.5 hours" },
    { name: "Jagdish Temple", reason: "Indo-Aryan carved temple dedicated to Lord Vishnu in the old city", category: "Spiritual Temple", exploreTimeText: "1 hour" },
    { name: "Saheliyon Ki Bari", reason: "Courtyard of Maidens with fountains, lotus pools, and marble elephants", category: "Historic Garden", exploreTimeText: "1 hour" },
    { name: "Fateh Sagar Lake", reason: "Picturesque lake with Nehru Park island and lakeside walking path", category: "Lake & Promenade", exploreTimeText: "1.5 hours" },
    { name: "Sajjangarh Monsoon Palace", reason: "Hilltop castle with panoramic sunset views over Udaipur's lakes", category: "Sunset Point", exploreTimeText: "2 hours" }
  ]
};

function localPlacesFallback(destination, interestFocus = []) {
  const norm = String(destination || "").trim().toLowerCase();

  for (const [key, places] of Object.entries(CURATED_REAL_DESTINATIONS)) {
    if (norm.includes(key) || key.includes(norm)) {
      return places;
    }
  }

  const focusText = interestFocus.length
    ? interestFocus.join(", ")
    : "Sightseeing";

  return [
    {
      name: `${destination} Central Heritage Center`,
      reason: "Popular historical and cultural site showcasing local heritage",
      category: focusText,
      exploreTimeText: "1.5 to 2 hours",
    },
    {
      name: `${destination} Scenic Viewpoint`,
      reason: "Picturesque panoramic overlook popular for photography and sunset",
      category: "Scenic Nature",
      exploreTimeText: "1 to 2 hours",
    },
    {
      name: `${destination} Historic Temple & Shrine`,
      reason: "Prominent spiritual sanctuary revered for regional architecture",
      category: "Spiritual & Culture",
      exploreTimeText: "1 to 1.5 hours",
    },
    {
      name: `${destination} Botanical Nature Park`,
      reason: "Peaceful green gardens with native flora and walking trails",
      category: "Nature & Walk",
      exploreTimeText: "1.5 to 2 hours",
    },
    {
      name: `${destination} Traditional Artisan Market`,
      reason: "Vibrant marketplace for authentic local crafts, souvenirs, and food",
      category: "Culture & Shopping",
      exploreTimeText: "1 to 2 hours",
    },
    {
      name: `${destination} Riverside Promenade`,
      reason: "Relaxing waterfront promenade popular for evening strolls",
      category: "Sightseeing",
      exploreTimeText: "1 to 1.5 hours",
    },
  ];
}

async function generateFamousPlacesWithAI(destination, interestFocus = []) {
  const focusText = interestFocus.length
    ? interestFocus.join(", ")
    : "general sightseeing";

  const fallback = { places: localPlacesFallback(destination, interestFocus) };

  const prompt = `
Return JSON only.

Destination: ${destination}
User interest focus: ${focusText}

Generate 6 famous subplaces.
Prioritize the user's focus strongly.

Format:
{
  "places": [
    {
      "name": "",
      "reason": "",
      "category": "",
      "exploreTimeText": ""
    }
  ]
}
`;

  const parsed = await generateJsonWithFallback(prompt, fallback);
  return safeArray(parsed?.places).slice(0, 6);
}

async function enrichPlaces(destination, places, weatherDescription = "") {
  const destinationGeo = await geocodeLocation(destination);
  const baseLat = destinationGeo?.lat ?? 20.5937;
  const baseLon = destinationGeo?.lon ?? 78.9629;

  const enriched = [];

  for (let i = 0; i < places.length; i++) {
    const place = places[i];
    let geo = null;
    try {
      geo = await geocodeLocation(`${place.name}, ${destination}`);
    } catch {
      geo = null;
    }

    // Offset slightly around base destination if Nominatim rate limits or misses subplace
    const lat = geo?.lat ?? Number((baseLat + (i + 1) * 0.012 * (i % 2 === 0 ? 1 : -1)).toFixed(5));
    const lon = geo?.lon ?? Number((baseLon + (i + 1) * 0.015 * (i % 3 === 0 ? 1 : -1)).toFixed(5));

    enriched.push({
      ...place,
      lat,
      lon,
      estimatedCostINR: estimatePlaceCostINR(place.name, place.category),
      weatherSuitability: weatherSuitabilityLabel(weatherDescription),
    });
  }

  return enriched;
}

function getBudgetTier(totalBudget, peopleCount) {
  const perPerson = totalBudget / Math.max(1, peopleCount || 1);

  if (perPerson <= 5000) return "budget";
  if (perPerson <= 15000) return "balanced";
  if (perPerson <= 35000) return "comfort";
  return "luxury";
}

function buildModePriceRange(totalBudget, peopleCount, type) {
  const total = Math.max(1000, Number(totalBudget || 0));
  const pax = Math.max(1, Number(peopleCount || 1));
  const perPersonTotal = total / pax;

  if (type === "airplane") {
    const low = Math.max(2500, Math.round(perPersonTotal * 0.28));
    const high = Math.max(low + 1500, Math.round(perPersonTotal * 0.5));
    return {
      perPersonMin: low,
      perPersonMax: high,
      totalMin: low * pax,
      totalMax: high * pax,
      perPerson: `₹${low.toLocaleString("en-IN")} - ₹${high.toLocaleString("en-IN")} per person`,
      total: `₹${(low * pax).toLocaleString("en-IN")} - ₹${(high * pax).toLocaleString("en-IN")} total`,
    };
  }

  if (type === "railway") {
    const low = Math.max(400, Math.round(perPersonTotal * 0.08));
    const high = Math.max(low + 400, Math.round(perPersonTotal * 0.18));
    return {
      perPersonMin: low,
      perPersonMax: high,
      totalMin: low * pax,
      totalMax: high * pax,
      perPerson: `₹${low.toLocaleString("en-IN")} - ₹${high.toLocaleString("en-IN")} per person`,
      total: `₹${(low * pax).toLocaleString("en-IN")} - ₹${(high * pax).toLocaleString("en-IN")} total`,
    };
  }

  const low = Math.max(800, Math.round(perPersonTotal * 0.12));
  const high = Math.max(low + 700, Math.round(perPersonTotal * 0.24));
  return {
    perPersonMin: low,
    perPersonMax: high,
    totalMin: low * pax,
    totalMax: high * pax,
    perPerson: `₹${low.toLocaleString("en-IN")} - ₹${high.toLocaleString("en-IN")} per person`,
    total: `₹${(low * pax).toLocaleString("en-IN")} - ₹${(high * pax).toLocaleString("en-IN")} total`,
  };
}

function localTravelModesFallback(startCity, destination, budget, peopleCount, travelStyle) {
  const budgetTier = getBudgetTier(budget, peopleCount);

  const airplanePrice = buildModePriceRange(budget, peopleCount, "airplane");
  const railwayPrice = buildModePriceRange(budget, peopleCount, "railway");
  const roadPrice = buildModePriceRange(budget, peopleCount, "road");

  return {
    airplane: {
      title: "Airplane",
      optionName: `${startCity || "Nearest city"} to ${destination} flight`,
      estimatedTime: "Fastest for long-distance travel",
      estimatedPrice: airplanePrice,
      availabilityName: "Likely via nearest airport route",
      bestFor: "Fast travel and reduced fatigue",
      budgetFit:
        budgetTier === "comfort" || budgetTier === "luxury"
          ? "Good fit for this budget"
          : "May feel costly for this budget",
      details:
        "Use nearest airport, then take local cab or transfer from airport to hotel.",
      note: "Estimated guidance, not a live flight schedule.",
    },
    railway: {
      title: "Railway",
      optionName: `${startCity || "Nearest city"} to ${destination} train route`,
      estimatedTime: "Usually moderate travel time",
      estimatedPrice: railwayPrice,
      availabilityName: "Direct or connecting train likely",
      bestFor: "Balanced cost and comfort",
      budgetFit:
        budgetTier === "budget" || budgetTier === "balanced"
          ? "Strong fit for this budget"
          : "Good value even with higher budget",
      details:
        "Check express, superfast, or overnight trains for better comfort and practical timing.",
      note: "Estimated guidance, not a live railway timetable.",
    },
    road: {
      title: "Road",
      optionName: `${startCity || "Nearest city"} to ${destination} road trip / bus`,
      estimatedTime: "Depends on road distance and traffic",
      estimatedPrice: roadPrice,
      availabilityName: "Cab, self-drive, or intercity bus usually available",
      bestFor: "Flexible route and nearby stops",
      budgetFit:
        budgetTier === "budget"
          ? "Useful when shared bus or budget cab is chosen"
          : "Good for flexibility and doorstep travel",
      details:
        "Useful when rail or flight access is weak, or when you want flexible stops on the way.",
      note: "Estimated guidance, not a live bus timetable.",
    },
  };
}

function chooseBestTravelMode({ travelModes, budget, peopleCount, travelStyle }) {
  const budgetTier = getBudgetTier(budget, peopleCount);
  const style = String(travelStyle || "").toLowerCase();

  let key = "railway";
  let reason =
    "Railway is usually the best balance of budget, comfort, and practical travel time.";

  if (style === "luxury" || budgetTier === "luxury") {
    key = "airplane";
    reason = "Airplane is best here because your budget supports faster and more comfortable travel.";
  } else if (style === "comfort" || budgetTier === "comfort") {
    key = "airplane";
    reason = "Airplane is a strong choice for comfort and time saving within this budget.";
  } else if (style === "budget" || budgetTier === "budget") {
    key = "railway";
    reason = "Railway is best because it usually saves more money while staying practical.";
  } else {
    key = "railway";
    reason = "Railway is best for balanced travel because it controls cost and keeps comfort reasonable.";
  }

  const mode = travelModes?.[key] || null;

  return {
    key,
    title: mode?.title || "Railway",
    optionName: mode?.optionName || "",
    estimatedTime: mode?.estimatedTime || "",
    estimatedPrice: mode?.estimatedPrice || {
      perPerson: "",
      total: "",
      totalMin: 0,
      totalMax: 0,
    },
    reason,
  };
}

async function buildTravelModesWithAI(startCity, destination, budget, peopleCount, travelStyle) {
  const fallback = localTravelModesFallback(
    startCity,
    destination,
    budget,
    peopleCount,
    travelStyle
  );

  const prompt = `
Return JSON only.

Start city: ${startCity || "Not provided"}
Destination: ${destination}
Total budget INR: ${budget}
People count: ${peopleCount}
Travel style: ${travelStyle}

I need practical but non-live travel suggestions.
Do NOT pretend these are live schedules.
Give likely route names, approximate times, rough price ranges, and likely availability.

Format:
{
  "airplane": {
    "title": "Airplane",
    "optionName": "",
    "estimatedTime": "",
    "estimatedPrice": {
      "perPersonMin": 0,
      "perPersonMax": 0,
      "totalMin": 0,
      "totalMax": 0,
      "perPerson": "",
      "total": ""
    },
    "availabilityName": "",
    "bestFor": "",
    "budgetFit": "",
    "details": "",
    "note": "Estimated guidance, not a live flight schedule."
  },
  "railway": {
    "title": "Railway",
    "optionName": "",
    "estimatedTime": "",
    "estimatedPrice": {
      "perPersonMin": 0,
      "perPersonMax": 0,
      "totalMin": 0,
      "totalMax": 0,
      "perPerson": "",
      "total": ""
    },
    "availabilityName": "",
    "bestFor": "",
    "budgetFit": "",
    "details": "",
    "note": "Estimated guidance, not a live railway timetable."
  },
  "road": {
    "title": "Road",
    "optionName": "",
    "estimatedTime": "",
    "estimatedPrice": {
      "perPersonMin": 0,
      "perPersonMax": 0,
      "totalMin": 0,
      "totalMax": 0,
      "perPerson": "",
      "total": ""
    },
    "availabilityName": "",
    "bestFor": "",
    "budgetFit": "",
    "details": "",
    "note": "Estimated guidance, not a live bus timetable."
  }
}
`;

  const parsed = await generateJsonWithFallback(prompt, fallback);
  const travelModes = {
    ...fallback,
    ...(parsed || {}),
    airplane: {
      ...fallback.airplane,
      ...(parsed?.airplane || {}),
      estimatedPrice: {
        ...fallback.airplane.estimatedPrice,
        ...(parsed?.airplane?.estimatedPrice || {}),
      },
    },
    railway: {
      ...fallback.railway,
      ...(parsed?.railway || {}),
      estimatedPrice: {
        ...fallback.railway.estimatedPrice,
        ...(parsed?.railway?.estimatedPrice || {}),
      },
    },
    road: {
      ...fallback.road,
      ...(parsed?.road || {}),
      estimatedPrice: {
        ...fallback.road.estimatedPrice,
        ...(parsed?.road?.estimatedPrice || {}),
      },
    },
  };

  return {
    ...travelModes,
    bestOption: chooseBestTravelMode({
      travelModes,
      budget,
      peopleCount,
      travelStyle,
    }),
  };
}

function buildRouteSummary(startName, orderedPlaces) {
  let totalKm = 0;
  const routeOrder = [];

  orderedPlaces.forEach((place) => {
    totalKm += num(place.fromPreviousDistanceKm, 0);
    routeOrder.push(place.name);
  });

  return {
    startLabel: startName,
    routeOrder,
    totalDistanceText: formatDistance(totalKm),
    totalDurationText: formatDurationFromKm(totalKm),
  };
}

function buildDayWiseRoutePlan(days, destination, orderedPlaces) {
  const totalDays = Math.max(1, Number(days || 1));
  const totalPlaces = orderedPlaces.length;
  const baseCount = Math.floor(totalPlaces / totalDays);
  const extra = totalPlaces % totalDays;

  let cursor = 0;

  return Array.from({ length: totalDays }).map((_, index) => {
    const countForDay = baseCount + (index < extra ? 1 : 0);
    const dayPlaces = orderedPlaces.slice(cursor, cursor + countForDay);
    cursor += countForDay;

    let dayDistanceKm = 0;
    const placeSequence = dayPlaces.map((place, placeIndex) => {
      const km = placeIndex === 0 ? 0 : num(place.fromPreviousDistanceKm, 0);
      dayDistanceKm += km;

      return {
        order: place.order,
        name: place.name,
        reason: place.reason,
        exploreTimeText: place.exploreTimeText,
        lat: place.lat,
        lon: place.lon,
        distanceFromPreviousText:
          placeIndex === 0 ? "Start point" : place.fromPreviousDistanceText,
        durationFromPreviousText:
          placeIndex === 0 ? "Start point" : place.fromPreviousDurationText,
      };
    });

    return {
      day: index + 1,
      title:
        index === 0
          ? `Day ${index + 1} fast start in ${destination}`
          : index === totalDays - 1
          ? `Day ${index + 1} final efficient cover in ${destination}`
          : `Day ${index + 1} reduced-distance sightseeing route`,
      routeOrderText: placeSequence.map((item) => item.name).join(" → "),
      totalDistanceText: formatDistance(dayDistanceKm),
      totalTravelTimeText: formatDurationFromKm(dayDistanceKm),
      optimizationNote:
        "Places are grouped in nearby sequence to reduce backtracking and help cover more places faster.",
      placeSequence,
      items: placeSequence.map((item) =>
        item.distanceFromPreviousText === "Start point"
          ? `${item.name} • explore ${item.exploreTimeText} • start here`
          : `${item.name} • explore ${item.exploreTimeText} • ${item.distanceFromPreviousText} • ${item.durationFromPreviousText}`
      ),
    };
  });
}

function buildBudgetAnalysis({
  budget,
  peopleCount,
  days,
  famousPlaces,
  travelModes,
}) {
  const totalBudget = Math.max(0, Number(budget || 0));
  const pax = Math.max(1, Number(peopleCount || 1));
  const totalDays = Math.max(1, Number(days || 1));

  const bestTravelCost = num(
    travelModes?.bestOption?.estimatedPrice?.totalMin,
    Math.round(totalBudget * 0.18)
  );

  const stayCost = Math.round(totalDays * 1800 * Math.max(1, Math.ceil(pax / 2)));
  const foodCost = Math.round(totalDays * pax * 450);
  const sightseeingCost = safeArray(famousPlaces).reduce(
    (sum, item) => sum + num(item?.estimatedCostINR?.entryFee, 0),
    0
  );
  const localTransportCost = safeArray(famousPlaces).reduce(
    (sum, item) => sum + num(item?.estimatedCostINR?.foodAndLocalTravel, 0),
    0
  );
  const otherCost = Math.round(totalBudget * 0.08);

  const estimatedTotal =
    bestTravelCost + stayCost + foodCost + sightseeingCost + localTransportCost + otherCost;

  const extraRequired = Math.max(0, estimatedTotal - totalBudget);
  const savingsLeft = Math.max(0, totalBudget - estimatedTotal);

  return {
    totalBudget,
    estimatedTotal,
    isSufficient: estimatedTotal <= totalBudget,
    extraRequired,
    savingsLeft,
    statusText:
      estimatedTotal <= totalBudget
        ? `Your given budget looks sufficient. Estimated savings left: ₹${savingsLeft.toLocaleString(
            "en-IN"
          )}.`
        : `Your given budget may be short. Extra amount required: ₹${extraRequired.toLocaleString(
            "en-IN"
          )}.`,
    breakdown: [
      { label: "Travel", amount: bestTravelCost },
      { label: "Stay", amount: stayCost },
      { label: "Food", amount: foodCost },
      { label: "Sightseeing", amount: sightseeingCost },
      { label: "Local Transport", amount: localTransportCost },
      { label: "Other", amount: otherCost },
    ],
  };
}

function buildFallbackPlan({
  destination,
  days,
  budget,
  peopleCount,
  travelStyle,
  weather,
  orderedPlaces,
  travelModes,
  budgetAnalysis,
}) {
  return {
    title: `${destination} Smart Trip Plan`,
    summary: `${destination} trip for ${peopleCount} people over ${days} days with ₹${budget} budget in ${travelStyle} style.`,
    destinationWhyFamous: `${destination} is known for popular sightseeing, local culture, food, and memorable visitor experiences.`,
    bestTimeToVisit: weather?.current?.description
      ? `Current weather: ${weather.current.description}. Plan outdoor visits accordingly.`
      : `Keep weather flexibility during your sightseeing plan.`,
    travelModes,
    itinerary: buildDayWiseRoutePlan(days, destination, orderedPlaces),
    budgetBreakdown: budgetAnalysis.breakdown,
    budgetStatus: {
      totalBudget: budgetAnalysis.totalBudget,
      estimatedTotal: budgetAnalysis.estimatedTotal,
      isSufficient: budgetAnalysis.isSufficient,
      extraRequired: budgetAnalysis.extraRequired,
      savingsLeft: budgetAnalysis.savingsLeft,
      statusText: budgetAnalysis.statusText,
    },
    transportAdvice:
      "Follow the shown day-wise route order to reduce backtracking. Visit crowded places early and keep nearby stops on the same day.",
    tips: [
      "Start early for popular places.",
      "Keep buffer time for traffic and queues.",
      "Carry water and weather-appropriate essentials.",
    ],
  };
}

async function generateStructuredTripPlan({
  destination,
  days,
  budget,
  peopleCount,
  travelStyle,
  weather,
  orderedPlaces,
  travelModes,
  interestFocus,
  budgetAnalysis,
}) {
  const fallback = null;

  const prompt = `
Return JSON only.

Destination: ${destination}
Days: ${days}
Budget INR: ${budget}
People count: ${peopleCount}
Travel style: ${travelStyle}
User interest focus: ${interestFocus.join(", ") || "general"}

Travel modes:
${JSON.stringify(travelModes, null, 2)}

Weather:
${JSON.stringify(weather || {}, null, 2)}

Ordered places:
${JSON.stringify(orderedPlaces, null, 2)}

Budget analysis:
${JSON.stringify(budgetAnalysis, null, 2)}

Format:
{
  "title": "",
  "summary": "",
  "destinationWhyFamous": "",
  "bestTimeToVisit": "",
  "travelModes": {
    "airplane": {
      "title": "",
      "optionName": "",
      "estimatedTime": "",
      "estimatedPrice": {
        "perPersonMin": 0,
        "perPersonMax": 0,
        "totalMin": 0,
        "totalMax": 0,
        "perPerson": "",
        "total": ""
      },
      "availabilityName": "",
      "bestFor": "",
      "budgetFit": "",
      "details": "",
      "note": ""
    },
    "railway": {
      "title": "",
      "optionName": "",
      "estimatedTime": "",
      "estimatedPrice": {
        "perPersonMin": 0,
        "perPersonMax": 0,
        "totalMin": 0,
        "totalMax": 0,
        "perPerson": "",
        "total": ""
      },
      "availabilityName": "",
      "bestFor": "",
      "budgetFit": "",
      "details": "",
      "note": ""
    },
    "road": {
      "title": "",
      "optionName": "",
      "estimatedTime": "",
      "estimatedPrice": {
        "perPersonMin": 0,
        "perPersonMax": 0,
        "totalMin": 0,
        "totalMax": 0,
        "perPerson": "",
        "total": ""
      },
      "availabilityName": "",
      "bestFor": "",
      "budgetFit": "",
      "details": "",
      "note": ""
    },
    "bestOption": {
      "key": "",
      "title": "",
      "optionName": "",
      "estimatedTime": "",
      "estimatedPrice": {
        "perPersonMin": 0,
        "perPersonMax": 0,
        "totalMin": 0,
        "totalMax": 0,
        "perPerson": "",
        "total": ""
      },
      "reason": ""
    }
  },
  "itinerary": [
    {
      "day": 1,
      "title": "",
      "routeOrderText": "",
      "totalDistanceText": "",
      "totalTravelTimeText": "",
      "optimizationNote": "",
      "placeSequence": [
        {
          "order": 1,
          "name": "",
          "reason": "",
          "exploreTimeText": "",
          "distanceFromPreviousText": "",
          "durationFromPreviousText": ""
        }
      ],
      "items": []
    }
  ],
  "budgetBreakdown": [
    { "label": "Travel", "amount": 0 },
    { "label": "Stay", "amount": 0 },
    { "label": "Food", "amount": 0 },
    { "label": "Sightseeing", "amount": 0 },
    { "label": "Local Transport", "amount": 0 },
    { "label": "Other", "amount": 0 }
  ],
  "budgetStatus": {
    "totalBudget": 0,
    "estimatedTotal": 0,
    "isSufficient": true,
    "extraRequired": 0,
    "savingsLeft": 0,
    "statusText": ""
  },
  "transportAdvice": "",
  "tips": []
}

Rules:
- focus strongly on user's selected interests
- keep route order practical
- create day-wise route sequence to cover places fast and reduce distance
- do not include a "why this plan" section
- keep travel mode wording clean
- budget breakdown must include Travel, Stay, Food, Sightseeing, Local Transport, Other
- budget status must clearly say whether budget is sufficient or extra is needed
`;

  return await generateJsonWithFallback(prompt, fallback);
}

export function extractUsefulProviders(providers = []) {
  return providers.map((provider) => ({
    _id: provider._id,
    businessName: provider.businessName,
    listingType: provider.listingType,
    city: provider.city,
    state: provider.state,
    description: provider.description,
    ratingAverage: provider.ratingAverage || 0,
    ratingCount: provider.ratingCount || 0,
    phone: provider.phone || "",
    whatsapp: provider.whatsapp || "",
    serviceImage: provider.serviceImage?.url || "",
    travelPlanner:
      provider.listingType === "travel_planner"
        ? {
            packageTitle: provider.travelPlanner?.packageTitle || "",
            durationText: provider.travelPlanner?.durationText || "",
            days: provider.travelPlanner?.days || 1,
            priceFrom: provider.travelPlanner?.priceFrom || 0,
            pricePerPerson: provider.travelPlanner?.pricePerPerson || 0,
            placesCovered: safeArray(provider.travelPlanner?.placesCovered),
            inclusions: safeArray(provider.travelPlanner?.inclusions),
            exclusions: safeArray(provider.travelPlanner?.exclusions),
          }
        : null,
    vehicles:
      provider.listingType === "vehicle"
        ? safeArray(provider.vehicles).map((vehicle) => ({
            _id: vehicle._id,
            vehicleType: vehicle.vehicleType,
            title: vehicle.title || "",
            price: vehicle.price || 0,
            priceUnit: vehicle.priceUnit || "per_day",
            capacity: vehicle.capacity || 1,
            fuelType: vehicle.fuelType || "",
            withDriver: !!vehicle.withDriver,
          }))
        : [],
  }));
}

function providerMatchScore(provider, destination) {
  const text = [
    provider.businessName,
    provider.city,
    provider.state,
    provider.description,
    provider.travelPlanner?.packageTitle,
    ...(provider.travelPlanner?.placesCovered || []),
  ]
    .join(" ")
    .toLowerCase();

  const dest = String(destination || "").toLowerCase();

  let score = 0;
  if (text.includes(dest)) score += 5;
  if (provider.city?.toLowerCase() === dest) score += 5;
  score += num(provider.ratingAverage);
  score += Math.min(num(provider.ratingCount) / 100, 2);

  return score;
}

export async function answerTripChat({ message, plan, history = [] }) {
  const localFallbackText =
    "I could not reach the AI service right now. Based on your plan, follow the shown route order, keep weather in mind, and visit the most crowded places early in the day.";

  const prompt = `
You are a helpful travel assistant.

Trip context:
${JSON.stringify(plan || {}, null, 2)}

Conversation history:
${JSON.stringify(history.slice(-8), null, 2)}

User message:
${message}

Instructions:
- answer only in this trip context
- help with route order, timing, weather, packing, local transport, and budgeting
- keep reply practical and short
`;

  return await generateTextWithFallback(prompt, localFallbackText);
}

export async function buildTripIntelligence({
  destination,
  startCity,
  days,
  budget,
  peopleCount,
  travelStyle,
  interestFocus = [],
  providersNormalized,
}) {
  const destinationGeo = await geocodeLocation(destination);
  const startGeo = startCity ? await geocodeLocation(startCity) : destinationGeo;

  const weather =
    destinationGeo?.lat != null && destinationGeo?.lon != null
      ? await getWeather(destinationGeo.lat, destinationGeo.lon)
      : null;

  const rawPlaces = await generateFamousPlacesWithAI(destination, interestFocus);
  const enrichedPlaces = await enrichPlaces(
    destination,
    rawPlaces,
    weather?.current?.description || ""
  );

  const orderedPlaces = optimizePlaceOrder(startGeo, enrichedPlaces).map((p, index) => ({
    ...p,
    crowdLabel: estimateCrowdLabel(index),
  }));

  const travelModes = await buildTravelModesWithAI(
    startCity,
    destination,
    budget,
    peopleCount,
    travelStyle
  );

  const routeSummary = buildRouteSummary(startCity || destination, orderedPlaces);

  const budgetAnalysis = buildBudgetAnalysis({
    budget,
    peopleCount,
    days,
    famousPlaces: orderedPlaces,
    travelModes,
  });

  const aiPlan = await generateStructuredTripPlan({
    destination,
    days,
    budget,
    peopleCount,
    travelStyle,
    weather,
    orderedPlaces,
    travelModes,
    interestFocus,
    budgetAnalysis,
  });

  const fallback = buildFallbackPlan({
    destination,
    days,
    budget,
    peopleCount,
    travelStyle,
    weather,
    orderedPlaces,
    travelModes,
    budgetAnalysis,
  });

  const plan = {
    ...fallback,
    ...(aiPlan || {}),
    itinerary:
      safeArray(aiPlan?.itinerary).length > 0
        ? aiPlan.itinerary
        : fallback.itinerary,
    budgetBreakdown:
      safeArray(aiPlan?.budgetBreakdown).length > 0
        ? aiPlan.budgetBreakdown
        : fallback.budgetBreakdown,
    budgetStatus: {
      ...fallback.budgetStatus,
      ...(aiPlan?.budgetStatus || {}),
    },
    travelModes: {
      ...travelModes,
      ...(aiPlan?.travelModes || {}),
      airplane: {
        ...travelModes.airplane,
        ...(aiPlan?.travelModes?.airplane || {}),
        estimatedPrice: {
          ...travelModes.airplane.estimatedPrice,
          ...(aiPlan?.travelModes?.airplane?.estimatedPrice || {}),
        },
      },
      railway: {
        ...travelModes.railway,
        ...(aiPlan?.travelModes?.railway || {}),
        estimatedPrice: {
          ...travelModes.railway.estimatedPrice,
          ...(aiPlan?.travelModes?.railway?.estimatedPrice || {}),
        },
      },
      road: {
        ...travelModes.road,
        ...(aiPlan?.travelModes?.road || {}),
        estimatedPrice: {
          ...travelModes.road.estimatedPrice,
          ...(aiPlan?.travelModes?.road?.estimatedPrice || {}),
        },
      },
      bestOption: {
        ...travelModes.bestOption,
        ...(aiPlan?.travelModes?.bestOption || {}),
        estimatedPrice: {
          ...travelModes.bestOption.estimatedPrice,
          ...(aiPlan?.travelModes?.bestOption?.estimatedPrice || {}),
        },
      },
    },
  };

  const recommendedTravelProviders = providersNormalized
    .filter((p) => p.listingType === "travel_planner")
    .sort(
      (a, b) => providerMatchScore(b, destination) - providerMatchScore(a, destination)
    )
    .slice(0, 4);

  const recommendedVehicleProviders = providersNormalized
    .filter((p) => p.listingType === "vehicle")
    .sort(
      (a, b) => providerMatchScore(b, destination) - providerMatchScore(a, destination)
    )
    .slice(0, 4);

  return {
    plan,
    weather,
    famousPlaces: orderedPlaces,
    routeSummary,
    mapData: {
      center: destinationGeo
        ? [destinationGeo.lat, destinationGeo.lon]
        : orderedPlaces[0]
        ? [orderedPlaces[0].lat, orderedPlaces[0].lon]
        : [20.5937, 78.9629],
      routeCoords: orderedPlaces.map((p) => [p.lat, p.lon]),
      markers: orderedPlaces.map((p) => ({
        name: p.name,
        reason: p.reason,
        order: p.order,
        lat: p.lat,
        lon: p.lon,
        exploreTimeText: p.exploreTimeText,
      })),
    },
    recommendedTravelProviders,
    recommendedVehicleProviders,
  };
}