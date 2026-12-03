import { create } from 'zustand';
import type { Job } from '../api/types';

interface JobsState {
  jobs: Job[];
  upsert: (job: Job) => void;
  remove: (id: string) => void;
  clearFinished: () => void;
}

export const useJobs = create<JobsState>(set => ({
  jobs: [],
  upsert: job =>
    set(current => {
      const index = current.jobs.findIndex(item => item.job_id === job.job_id);
      if (index < 0) {
        return { jobs: [job, ...current.jobs] };
      }
      const jobs = [...current.jobs];
      jobs[index] = job;
      return { jobs };
    }),
  remove: id => set(current => ({ jobs: current.jobs.filter(job => job.job_id !== id) })),
  clearFinished: () =>
    set(current => ({
      jobs: current.jobs.filter(
        job => job.state !== 'done' && job.state !== 'failed' && job.state !== 'cancelled',
      ),
    })),
}));
