import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { CameraCapture } from './CameraCapture';
import { Icon } from './Icon';

/**
 * An image the phone can decode. Chrome and Firefox on Windows/Linux give a
 * .heic/.heif file (an iPhone photo) an empty type, so it was dropped
 * silently; the phone reads HEIC itself.
 */
export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return file.type === '' && /\.(heic|heif)$/i.test(file.name);
}

export interface PickedImage {
  file: File;
  previewUrl: string;
}

/**
 * Rebuilds the preview URL for a PickedImage restored from storage —
 * blob: URLs die with the page that created them.
 */
export function revivePickedImage(stored: PickedImage | null): PickedImage | null {
  return stored ? { file: stored.file, previewUrl: URL.createObjectURL(stored.file) } : stored;
}

/**
 * Frees a picked image's preview URL. Clear calls this: the dropzone is
 * remounted (new key) before it sees the null preview, so a URL revived from
 * storage would otherwise pin its File until the page unloads.
 */
export function releasePickedImage(image: PickedImage | null | undefined): void {
  if (image?.previewUrl.startsWith('blob:')) URL.revokeObjectURL(image.previewUrl);
}

export function ImageDropzone({
  onPick,
  label = 'Drop an image or click to browse',
  preview: previewProp,
}: {
  onPick: (image: PickedImage) => void;
  label?: string;
  /** Controlled preview URL; pass null for the empty state. Omit to let the dropzone track its own. */
  preview?: string | null;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [internalPreview, setInternalPreview] = useState<string | null>(null);
  const preview = previewProp !== undefined ? previewProp : internalPreview;
  // Each object URL pins its file in memory until revoked.
  const previewRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    },
    [],
  );

  // Controlled previews include URLs this component never made — ones
  // `revivePickedImage` minted during hydration. Revoke whichever URL a new
  // preview (or a clear) replaces, or it pins its File until page unload.
  // Revoking an already-revoked URL is a no-op, so overlap with previewRef
  // is harmless.
  const lastControlledRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastControlledRef.current;
    const current = previewProp ?? null;
    if (previous && previous !== current && previous.startsWith('blob:')) {
      URL.revokeObjectURL(previous);
    }
    lastControlledRef.current = current;
  }, [previewProp]);

  const handleFile = useCallback(
    (file: File | undefined) => {
      if (!file || !isImageFile(file)) return;
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      const url = URL.createObjectURL(file);
      previewRef.current = url;
      setInternalPreview(url);
      onPick({ file, previewUrl: url });
    },
    [onPick],
  );

  const onDrop = useCallback(
    (event: DragEvent) => {
      event.preventDefault();
      setDragging(false);
      handleFile(event.dataTransfer.files?.[0]);
    },
    [handleFile],
  );

  if (capturing) {
    return (
      <CameraCapture
        onCapture={(photo) => {
          setCapturing(false);
          handleFile(photo);
        }}
        onCancel={() => setCapturing(false)}
      />
    );
  }

  return (
    <div className="relative">
      <button
        type="button"
        // The preview image would otherwise become the button's whole name.
        aria-label={label}
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex min-h-32 w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-4 text-sm transition-colors ${
          dragging ? 'border-cyan-a bg-cyan-a/10 text-cyan-a' : 'border-line text-ink-3 hover:border-cyan-a/50'
        }`}
      >
        {preview ? (
          <img src={preview} alt="Selected input" className="max-h-40 rounded-lg object-contain" />
        ) : (
          <>
            <Icon name="image" size={28} className="text-ink-3" />
            <span>{label}</span>
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/*,.heic,.heif"
          hidden
          data-testid="image-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Reset, so choosing the same file again still fires change.
            event.target.value = '';
            handleFile(file);
          }}
        />
      </button>
      <button
        type="button"
        onClick={() => setCapturing(true)}
        title="Take a photo with the camera"
        aria-label="Take a photo with the camera"
        className="absolute right-2 top-2 rounded-lg border border-line bg-panel-2/80 p-1.5 text-ink-3 transition-colors hover:border-cyan-a/40 hover:text-cyan-a"
      >
        <Icon name="camera" size={16} />
      </button>
    </div>
  );
}
