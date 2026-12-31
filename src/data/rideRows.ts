/** Event labels that say who sits in what (`riders.ts`; the overlay of many matches reads them in its workers). */
export const RIDE_ROW = /^(seated|vehicle)$/i;
export const ON_FOOT = /^(position|pos|move|sample|spawn|spawned|respawn|death|died|dead|killed|wounded|revived?|seat_out)$/i;
/** Rows that say what a vehicle's own track is, where the table has an id a thing (`entity`). */
export const VEHICLE_ROW = /^(vehicle|spawn|damaged|destroyed|removed)$/i;
