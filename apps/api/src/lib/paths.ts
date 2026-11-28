import path from 'node:path';

export interface Paths {
  root: string;
  uploadsDir: string;
  uploadFile(uploadId: string): string;
  videoDir(videoId: string): string;
}

export function makePaths(dataDir: string): Paths {
  const root = path.resolve(dataDir);
  return {
    root,
    uploadsDir: path.join(root, '_uploads'),
    uploadFile: (id) => path.join(root, '_uploads', `${id}.bin`),
    videoDir: (id) => path.join(root, 'v', id),
  };
}
