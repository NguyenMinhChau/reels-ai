import type { MediaAssetMap } from './canvasRenderer';

/**
 * Mutable binary asset store kept outside Zustand so Canvas 60fps rendering
 * and AudioBuffer decoding never trigger unnecessary React re-renders.
 */
class MediaRegistry {
  assets: MediaAssetMap = {
    images: new Map(),
    videos: new Map()
  };
  audioBuffers = new Map<string, AudioBuffer>();
  customBgmBuffer: AudioBuffer | null = null;
  customBgmName = '';

  async loadImageForKey(key: string, url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.assets.images.set(key, img);
        resolve(img);
      };
      img.onerror = () => reject(new Error('Không tải được ảnh'));
      img.src = url;
    });
  }

  async loadVideoForKey(key: string, url: string): Promise<HTMLVideoElement> {
    return new Promise((resolve, reject) => {
      const vid = document.createElement('video');
      vid.preload = 'auto';
      vid.muted = true;
      vid.playsInline = true;
      vid.loop = true;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.assets.videos.set(key, vid);
        resolve(vid);
      };
      const timer = setTimeout(finish, 2000);
      vid.onloadeddata = () => {
        clearTimeout(timer);
        finish();
      };
      vid.onerror = () => {
        clearTimeout(timer);
        if (!done) {
          done = true;
          reject(new Error('Không đọc được file video'));
        }
      };
      vid.src = url;
      vid.load();
    });
  }

  clearSceneMedia(sceneId: string) {
    this.assets.images.delete(sceneId);
    this.assets.videos.delete(sceneId);
  }
}

export const mediaRegistry = new MediaRegistry();
