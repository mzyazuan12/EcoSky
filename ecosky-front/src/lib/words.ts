const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
export const n = (x: number) => whole.format(x);
export const kmh = (knots: number) => n(knots * 1.852);
export const tonnes = (kg: number) => (Math.abs(kg) < 100000 ? (kg / 1000).toFixed(1) : n(kg / 1000));
export const percent = (x: number) => { const s = Math.abs(x).toFixed(1); return `${x < 0 && s !== "0.0" ? "−" : ""}${s}%`; };
export const signed = (x: number, digits = 1) => `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(digits)}`;
export const hours = (minutes: number) => { const m = Math.round(minutes); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
export const ago = (seconds: number) => { const m = Math.round(seconds / 60); return m < 1 ? "just now" : m === 1 ? "a minute ago" : m < 90 ? `${m} minutes ago` : `${Math.round(m / 60)} hours ago`; };
export const compass = (deg: number) => ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
/** The part of an airport's city worth showing: sources add districts in brackets and after commas. */
export const town = (p: { city: string; name: string }) => (p.city || p.name).split(/[(,/]/)[0].trim();
export const place = (lat: number, lon: number) => `${Math.abs(Math.round(lat))}° ${lat < 0 ? "south" : "north"}, ${Math.abs(Math.round(lon))}° ${lon < 0 ? "west" : "east"}`;
export const hazard = (code: string) =>
  ({ TS: "Thunderstorms", CONVECTIVE: "Thunderstorms", TURB: "Turbulence", ICE: "Icing", VA: "Volcanic ash", TC: "Tropical cyclone", MTW: "Mountain waves", DS: "Dust storm", SS: "Sandstorm", IFR: "Low cloud" })[code] ?? code;
