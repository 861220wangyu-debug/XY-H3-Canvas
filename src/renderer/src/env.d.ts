/// <reference types="vite/client" />
import type { TwyApi } from '../../preload/index'

declare global {
  interface Window {
    api: TwyApi
  }
}

export {}
