export const SRI_LANKA_CENTER = {
    lat: 7.8731,
    lng: 80.7718,
    zoom: 7,
};

export const WELIGAMA_CENTER = {
    lat: 5.975,
    lng: 80.4297,
    zoom: 13,
};

// Exact existing areas from WeligamaAds forms and filters, mapped to real-world approximate coordinates
export const EXISTING_WELIGAMA_AREAS = [
    { name: "Borala", lat: 5.9833, lng: 80.4167, district: "Matara" },
    { name: "Denipitiya", lat: 5.9832, lng: 80.4524, district: "Matara" },
    { name: "Galbokka", lat: 5.9779, lng: 80.4290, district: "Matara" },
    { name: "Galkaduwa", lat: 5.9710, lng: 80.4250, district: "Matara" },
    { name: "Hettiweediya", lat: 5.9758, lng: 80.4272, district: "Matara" },
    { name: "Horagoda", lat: 6.0333, lng: 80.4667, district: "Matara" },
    { name: "Kapuwatta", lat: 5.9883, lng: 80.4462, district: "Matara" },
    { name: "Koledanda", lat: 5.9900, lng: 80.4400, district: "Matara" },
    { name: "Kokmaduwa", lat: 6.0167, lng: 80.4333, district: "Matara" },
    { name: "Kottagoda", lat: 5.9489, lng: 80.6303, district: "Matara" },
    { name: "Kubalgama", lat: 5.9613, lng: 80.4020, district: "Matara" },
    { name: "Maduragoda", lat: 5.9857, lng: 80.4384, district: "Matara" },
    { name: "Midigama", lat: 5.9719, lng: 80.3918, district: "Matara" },
    { name: "Mirissa", lat: 5.9458, lng: 80.4597, district: "Matara" },
    { name: "Mudugamuwa", lat: 5.9845, lng: 80.4190, district: "Matara" },
    { name: "New Street", lat: 5.9746, lng: 80.4310, district: "Matara" },
    { name: "Palalla", lat: 6.0000, lng: 80.4333, district: "Matara" },
    { name: "Palena", lat: 5.9705, lng: 80.4468, district: "Matara" },
    { name: "Polwathunodara", lat: 5.9649, lng: 80.4573, district: "Matara" },
    { name: "Sea Road", lat: 5.9732, lng: 80.4282, district: "Matara" },
    { name: "Thelijjavila", lat: 6.0215, lng: 80.4931, district: "Matara" },
    { name: "Walana", lat: 5.9785, lng: 80.4155, district: "Matara" },
    { name: "Walliwala", lat: 5.9717, lng: 80.4080, district: "Matara" },
    { name: "Warakapitiya", lat: 5.9833, lng: 80.4667, district: "Matara" },
    { name: "Welihinda", lat: 5.9833, lng: 80.4500, district: "Matara" },
    { name: "Welipitiya", lat: 6.0078, lng: 80.4434, district: "Matara" },
];

export const AREA_ALIASES = {
    pelena: "Palena",
    kumbalgama: "Kubalgama",
    telijjawila: "Thelijjavila",
    polwathumodara: "Polwathunodara",
    weligama: "Weligama",
    ahangama: "Ahangama",
    matara: "Matara",
};

export const EXTRA_FALLBACK_COORDINATES = {
    Weligama: { lat: 5.9750, lng: 80.4297, district: "Matara" },
    Ahangama: { lat: 5.9736, lng: 80.3630, district: "Galle" },
    Matara: { lat: 5.9549, lng: 80.5550, district: "Matara" },
    Galle: { lat: 6.0535, lng: 80.2210, district: "Galle" },
    Colombo: { lat: 6.9271, lng: 79.8612, district: "Colombo" },
};

export const normalizeAreaKey = (value) =>
    String(value || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");

export const findAreaCoordinate = (areaName, configuredAreas = []) => {
    const key = normalizeAreaKey(areaName);
    if (!key) return null;

    const aliasName = AREA_ALIASES[key];
    const targetKey = aliasName ? normalizeAreaKey(aliasName) : key;

    const fromDb = configuredAreas.find(
        (item) => normalizeAreaKey(item.name) === targetKey || normalizeAreaKey(item.name) === key
    );
    if (fromDb && Number.isFinite(fromDb.lat) && Number.isFinite(fromDb.lng)) {
        return {
            name: fromDb.name,
            lat: Number(fromDb.lat),
            lng: Number(fromDb.lng),
            district: fromDb.district || "Matara",
        };
    }

    const fromDefault = EXISTING_WELIGAMA_AREAS.find(
        (item) => normalizeAreaKey(item.name) === targetKey || normalizeAreaKey(item.name) === key
    );
    if (fromDefault) return fromDefault;

    const fallbackEntry = Object.entries(EXTRA_FALLBACK_COORDINATES).find(
        ([name]) => normalizeAreaKey(name) === targetKey || normalizeAreaKey(name) === key
    );
    if (fallbackEntry) {
        return { name: fallbackEntry[0], ...fallbackEntry[1] };
    }

    return null;
};
