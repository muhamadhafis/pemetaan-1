export class WakeLockManager {
  private sentinel: WakeLockSentinel | null = null;
  private active = false;
  private onVisibility = () => {
    if (this.active && document.visibilityState === "visible") {
      void this.acquire();
    }
  };

  static isSupported(): boolean {
    return typeof navigator !== "undefined" && "wakeLock" in navigator;
  }

  async enable(): Promise<boolean> {
    this.active = true;
    document.addEventListener("visibilitychange", this.onVisibility);
    return this.acquire();
  }

  async disable(): Promise<void> {
    this.active = false;
    document.removeEventListener("visibilitychange", this.onVisibility);
    if (this.sentinel) {
      try {
        await this.sentinel.release();
      } catch {
        // ignore release error
      }
      this.sentinel = null;
    }
  }

  private async acquire(): Promise<boolean> {
    if (!WakeLockManager.isSupported()) return false;
    try {
      this.sentinel = await navigator.wakeLock.request("screen");
      return true;
    } catch {
      return false;
    }
  }
}
