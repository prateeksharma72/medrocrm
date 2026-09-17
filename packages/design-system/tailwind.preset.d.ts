import type { Config } from 'tailwindcss';

/** Types for the JS preset, so TypeScript consumers (the scale test) can import it. */
declare const preset: Partial<Config>;
export default preset;
