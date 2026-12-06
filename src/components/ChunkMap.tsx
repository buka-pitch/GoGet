import type { Chunk } from "../types";

interface ChunkMapProps {
  chunks: Chunk[];
  totalBytes: number;
}

const PALETTE = ["#5fe2ff", "#8b7cff", "#4fd1a5", "#f5c26b", "#ff7a9c", "#6ea8ff"];

export default function ChunkMap({ chunks, totalBytes }: ChunkMapProps) {
  if (chunks.length === 0 || totalBytes <= 0) {
    return <div className="chunkmap chunkmap-empty" aria-hidden="true" />;
  }

  return (
    <div className="chunkmap" role="img" aria-label={`${chunks.length} parallel segments`}>
      {chunks.map((chunk, index) => {
        const left = (chunk.start / totalBytes) * 100;
        const width = Math.max(((chunk.end - chunk.start) / totalBytes) * 100, 0.35);
        const progress =
          chunk.end > chunk.start
            ? Math.min(1, Math.max(0, (chunk.current - chunk.start) / (chunk.end - chunk.start)))
            : 1;
        const color = PALETTE[index % PALETTE.length];
        return (
          <span
            key={chunk.id}
            className="chunk-seg"
            style={{
              left: `${left}%`,
              width: `calc(${width}% - 1px)`,
              background: `linear-gradient(90deg, ${color} 0%, ${color} ${progress * 100}%, #171b22 ${progress * 100}%, #171b22 100%)`,
            }}
          >
            <span className="chunk-seg-label">{chunk.id + 1}</span>
          </span>
        );
      })}
    </div>
  );
}
