const POSTAL_API_URL = 'https://api.postalpincode.in/pincode/';

async function lookupIndianPincode(pincode) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${POSTAL_API_URL}${encodeURIComponent(pincode)}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Postal lookup returned HTTP ${response.status}.`);
    const payload = await response.json();
    const result = Array.isArray(payload) ? payload[0] : null;
    const offices = Array.isArray(result?.PostOffice) ? result.PostOffice : [];
    if (result?.Status !== 'Success' || !offices.length) return null;

    const office = offices.find((item) => item.State && (item.District || item.Block)) || offices[0];
    return {
      pincode,
      city: office.District || office.Block || '',
      state: office.State || '',
      postOffice: office.Name || '',
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function lookupIndianPincodesByCity(city, state) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`https://api.postalpincode.in/postoffice/${encodeURIComponent(city)}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Postal lookup returned HTTP ${response.status}.`);
    const payload = await response.json();
    const result = Array.isArray(payload) ? payload[0] : null;
    const offices = Array.isArray(result?.PostOffice) ? result.PostOffice : [];
    if (result?.Status !== 'Success' || !offices.length) return [];
    const normalizedState = String(state || '').trim().toLowerCase();
    return [...new Map(offices
      .filter((office) => !normalizedState || String(office.State || '').trim().toLowerCase() === normalizedState)
      .filter((office) => /^\d{6}$/.test(String(office.Pincode || '')))
      .map((office) => [office.Pincode, { pincode: office.Pincode, postOffice: office.Name || '' }]))
      .values()];
  } finally {
    clearTimeout(timeout);
  }
}

async function reverseGeocodeCoordinates(latitude, longitude) {
  const query = new URLSearchParams({ lat: String(latitude), lon: String(longitude), lang: 'en' });
  const response = await fetch(`https://photon.komoot.io/reverse?${query}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'SheltorPartnerPortal/1.0' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Reverse geocoding returned HTTP ${response.status}.`);
  const payload = await response.json();
  const properties = payload?.features?.[0]?.properties;
  if (!properties) return null;
  return {
    address1: [properties.housenumber, properties.street].filter(Boolean).join(' '),
    landmark: properties.suburb || properties.locality || properties.neighbourhood || '',
    city: properties.city || properties.town || properties.village || properties.municipality || properties.district || properties.county || '',
    state: properties.state || '',
    pincode: String(properties.postcode || '').match(/\b\d{6}\b/)?.[0] || '',
    latitude: String(latitude),
    longitude: String(longitude),
  };
}

module.exports = { lookupIndianPincode, lookupIndianPincodesByCity, reverseGeocodeCoordinates };
