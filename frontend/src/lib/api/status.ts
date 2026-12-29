import { apiRequest, uploadFile, uploadLargeVideo } from './client'
import { type Status } from './types'

const DIRECT_VIDEO_UPLOAD_THRESHOLD_BYTES = 8 * 1024 * 1024

export async function listNearbyStatuses(): Promise<Status[]> {
  return apiRequest<Status[]>('/statuses/nearby')
}

export async function createStatus(file: File): Promise<Status> {
  if (
    file.size > DIRECT_VIDEO_UPLOAD_THRESHOLD_BYTES &&
    (file.type === 'video/mp4' || file.type === 'video/webm')
  ) {
    return uploadLargeVideo<Status>(file, 'status')
  }
  return uploadFile<Status>('/statuses', file)
}
