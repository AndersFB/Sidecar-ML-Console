import { describe, expect, it, vi } from 'vitest';
import { releasePickedImage } from '../components/ImageDropzone';
import { render, screen } from '@testing-library/react';
import { ConnectionProvider } from '../state/ConnectionContext';
import { PosePanel } from '../panels/PosePanel';
import { PersonSegPanel } from '../panels/PersonSegPanel';
import { SubjectMaskPanel } from '../panels/SubjectMaskPanel';

describe('releasePickedImage', () => {
  it('revokes a blob preview so Clear frees a revived image', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    releasePickedImage({ file: new File(['x'], 'a.png'), previewUrl: 'blob:http://x/1' });
    expect(revoke).toHaveBeenCalledWith('blob:http://x/1');
    revoke.mockClear();
    releasePickedImage(null);
    releasePickedImage({ file: new File(['x'], 'a.png'), previewUrl: 'data:image/png;base64,' });
    expect(revoke).not.toHaveBeenCalled();
    revoke.mockRestore();
  });
});


describe('panel selects have accessible names', () => {
  it.each([
    [PosePanel, 'Detect'],
    [PersonSegPanel, 'Quality'],
    [SubjectMaskPanel, 'Output'],
  ])('%o names its select', (Panel, name) => {
    render(<ConnectionProvider><Panel /></ConnectionProvider>);
    expect(screen.getByRole('combobox', { name })).toBeInTheDocument();
  });
});
