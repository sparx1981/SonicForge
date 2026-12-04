import type { Patch, PatchMetadata } from '../server/types.js';

export function makeSound(metadata: PatchMetadata): Patch['createSound'];
