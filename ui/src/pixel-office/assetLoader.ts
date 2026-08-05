/**
 * Pixel-office asset loader — fetches the pixel-agents sprite PNGs from
 * /pixel-assets/, decodes them in the browser via canvas, and registers them
 * with the office engine's setters. Adapted from pixel-agents' browserMock.ts
 * (MIT, (c) 2026 Pablo De Lucca) — their message-dispatch transport replaced
 * with direct setter calls.
 */

import { rgbaToHex } from './core-assets/colorUtils.js';
import {
  CHAR_FRAME_H,
  CHAR_FRAME_W,
  CHAR_FRAMES_PER_ROW,
  CHARACTER_DIRECTIONS,
  FLOOR_TILE_SIZE,
  WALL_BITMASK_COUNT,
  WALL_GRID_COLS,
  WALL_PIECE_HEIGHT,
  WALL_PIECE_WIDTH,
} from './core-assets/constants.js';
import type { AssetIndex, CatalogEntry, CharacterDirectionSprites } from './core-assets/types.js';
import { setCharacterTemplates } from './office/sprites/spriteData.js';
import { setFloorSprites } from './office/floorTiles.js';
import { setWallSprites } from './office/wallTiles.js';
import { setCarpetSprites } from './office/sprites/carpetTiles.js';
import { buildDynamicCatalog } from './office/layout/furnitureCatalog.js';

const BASE = '/pixel-assets/';

interface DecodedPng {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function getPixel(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
}

function readSprite(
  png: DecodedPng,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0,
): string[][] {
  const sprite: string[][] = [];
  for (let y = 0; y < height; y++) {
    const row: string[] = [];
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = getPixel(png.data, png.width, offsetX + x, offsetY + y);
      row.push(rgbaToHex(r, g, b, a));
    }
    sprite.push(row);
  }
  return sprite;
}

async function decodePng(url: string): Promise<DecodedPng> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch PNG: ${url} (${res.status})`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Failed to create 2d canvas context for PNG decode');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: imageData.data };
}

async function decodeCharacters(index: AssetIndex): Promise<CharacterDirectionSprites[]> {
  const out: CharacterDirectionSprites[] = [];
  for (const rel of index.characters) {
    const png = await decodePng(`${BASE}characters/${rel}`);
    const byDir: CharacterDirectionSprites = { down: [], up: [], right: [] };
    for (let dirIdx = 0; dirIdx < CHARACTER_DIRECTIONS.length; dirIdx++) {
      const dir = CHARACTER_DIRECTIONS[dirIdx];
      const rowOffsetY = dirIdx * CHAR_FRAME_H;
      const frames: string[][][] = [];
      for (let frame = 0; frame < CHAR_FRAMES_PER_ROW; frame++) {
        frames.push(readSprite(png, CHAR_FRAME_W, CHAR_FRAME_H, frame * CHAR_FRAME_W, rowOffsetY));
      }
      byDir[dir] = frames;
    }
    out.push(byDir);
  }
  return out;
}

async function decodeFloors(index: AssetIndex): Promise<string[][][]> {
  const out: string[][][] = [];
  for (const rel of index.floors) {
    const png = await decodePng(`${BASE}floors/${rel}`);
    out.push(readSprite(png, FLOOR_TILE_SIZE, FLOOR_TILE_SIZE));
  }
  return out;
}

async function decodeWalls(index: AssetIndex): Promise<string[][][][]> {
  const out: string[][][][] = [];
  for (const rel of index.walls) {
    const png = await decodePng(`${BASE}walls/${rel}`);
    const set: string[][][] = [];
    for (let mask = 0; mask < WALL_BITMASK_COUNT; mask++) {
      const ox = (mask % WALL_GRID_COLS) * WALL_PIECE_WIDTH;
      const oy = Math.floor(mask / WALL_GRID_COLS) * WALL_PIECE_HEIGHT;
      set.push(readSprite(png, WALL_PIECE_WIDTH, WALL_PIECE_HEIGHT, ox, oy));
    }
    out.push(set);
  }
  return out;
}

async function decodeFurniture(catalog: CatalogEntry[]): Promise<Record<string, string[][]>> {
  const out: Record<string, string[][]> = {};
  for (const entry of catalog) {
    const png = await decodePng(`${BASE}${entry.furniturePath}`);
    out[entry.id] = readSprite(png, entry.width, entry.height);
  }
  return out;
}

let loaded = false;

/**
 * Load all pixel-office sprites into the engine and return the default office
 * layout. Idempotent — subsequent calls are no-ops returning the cached layout.
 */
export async function loadPixelOfficeAssets(): Promise<unknown> {
  if (loaded) return cachedLayout;

  const [index, catalog] = await Promise.all([
    fetch(`${BASE}asset-index.json`).then((r) => r.json()) as Promise<AssetIndex>,
    fetch(`${BASE}furniture-catalog.json`).then((r) => r.json()) as Promise<CatalogEntry[]>,
  ]);

  const [characters, floorSprites, wallSets, furnitureSprites] = await Promise.all([
    decodeCharacters(index),
    decodeFloors(index),
    decodeWalls(index),
    decodeFurniture(catalog),
  ]);

  setCharacterTemplates(characters);
  setFloorSprites(floorSprites);
  setWallSprites(wallSets);
  setCarpetSprites([]); // carpets optional; empty = no carpet variants
  buildDynamicCatalog({ catalog, sprites: furnitureSprites });

  cachedLayout = index.defaultLayout
    ? await fetch(`${BASE}${index.defaultLayout}`).then((r) => r.json())
    : null;
  loaded = true;
  return cachedLayout;
}

let cachedLayout: unknown = null;
