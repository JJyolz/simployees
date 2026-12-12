import { frames } from './frames';
import { Assets, Rectangle, Sprite, Texture, type Container } from 'pixi.js';
import atlasUrl from './furniture.png';
import { toScreen } from './iso';

export type Prop = keyof typeof frames;

export async function loadFurniture() {
  const { source } = await Assets.load<Texture>(atlasUrl);
  const textures = new Map<Prop, Texture>();
  return (layer: Container, key: Prop, x: number, y: number, width: number, flip = false) => {
    let texture = textures.get(key);
    if (!texture) {
      const [left, top, w, h] = frames[key];
      texture = new Texture({ source, frame: new Rectangle(left, top, w, h) });
      textures.set(key, texture);
    }
    const item = new Sprite(texture);
    item.anchor.set(0.5, 0.87);
    const at = toScreen(x, y);
    item.position.set(at.sx, at.sy);
    item.scale.set((flip ? -width : width) / texture.width, width / texture.width);
    item.zIndex = x + y;
    layer.addChild(item);
    return item;
  };
}
