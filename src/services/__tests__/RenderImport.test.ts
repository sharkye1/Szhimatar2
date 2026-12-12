import { beforeEach, describe, expect, it, vi } from 'vitest';
import RenderService from '../RenderService';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/tauri', () => ({ invoke }));

describe('render input import', () => {
  beforeEach(() => {
    invoke.mockReset();
    for (const job of RenderService.getJobs()) {
      RenderService.removeFromQueue(job.id);
    }
  });

  it('probes a batch in one call and applies metadata in input order', async () => {
    const first = 'C:\\Videos\\first.mp4';
    const second = 'C:/Videos/second.mkv';
    invoke.mockResolvedValue([
      { durationSeconds: 42, inputSizeBytes: 2 * 1024 * 1024 },
      { durationSeconds: 0, inputSizeBytes: 1024 * 1024 },
    ]);

    const jobs = await RenderService.addToQueue([first, second, 'c:/videos/FIRST.mp4'], true);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('get_render_input_metadata', {
      inputPaths: [first, second],
    });
    expect(jobs.map((job) => job.inputPath)).toEqual([first, second]);
    expect(jobs[0]).toMatchObject({ durationSeconds: 42, trimEndSec: 42, inputSize: '2.0 MB' });
    expect(jobs[1]).toMatchObject({ durationSeconds: 0, trimEndSec: 0, inputSize: '1.0 MB' });
    expect(RenderService.getJobs()).toEqual(jobs);
  });

  it('rechecks duplicates when another batch finishes first', async () => {
    const path = 'C:/Videos/clip.mp4';
    const metadata = [{ durationSeconds: 12, inputSizeBytes: 1024 }];
    let finishFirst!: (value: typeof metadata) => void;
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishFirst = resolve;
    }));
    invoke.mockResolvedValueOnce(metadata);

    const first = RenderService.addToQueue([path], true);
    expect(await RenderService.addToQueue([path], true)).toHaveLength(1);
    finishFirst(metadata);

    expect(await first).toEqual([]);
    expect(RenderService.getJobs()).toHaveLength(1);
  });

  it('uses the same metadata for re-renders and keeps their explicit trim', async () => {
    invoke.mockResolvedValue([{ durationSeconds: 30, inputSizeBytes: 1024 }]);

    const job = await RenderService.addToQueueWithOutput('in.mp4', 'out.mp4', 5, 15);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('get_render_input_metadata', {
      inputPaths: ['in.mp4'],
    });
    expect(job).toMatchObject({ outputPath: 'out.mp4', trimStartSec: 5, trimEndSec: 15 });
  });
});
