/** Horloge murale en millisecondes, avec précision sous-milliseconde.
 * Le navigateur utilise la même formule (performance.timeOrigin + performance.now()) :
 * serveur et navigateur tournent sur la même machine, les instants sont comparables. */
export const now = (): number => performance.timeOrigin + performance.now();
