// Encryption service for OAuth credentials
export class EncryptionService {
  private key: string;
  private crypto: Crypto;

  constructor(key: string) {
    this.key = key;
    // Support both Cloudflare Workers and Node.js environments
    this.crypto = (() => {
      if (typeof globalThis !== 'undefined' && (globalThis as any).crypto) {
        return (globalThis as any).crypto;
      }
      if (typeof (globalThis as any).window !== 'undefined' && (globalThis as any).window.crypto) {
        return (globalThis as any).window.crypto;
      }
      // Fallback to Node.js crypto.webcrypto
      return require('crypto').webcrypto;
    })();
  }

  async encrypt(text: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(text);
    
    // Generate a random IV - use instance crypto for cross-platform compatibility
    const iv = this.crypto.getRandomValues(new Uint8Array(12));
    
    // Derive a proper 256-bit key from the provided key using PBKDF2
    const keyMaterial = await this.crypto.subtle.importKey(
      'raw',
      encoder.encode(this.key),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );

    const cryptoKey = await this.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: encoder.encode('ai-agent-salt'), // Use a fixed salt for consistency
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );

    // Encrypt the data
    const encrypted = await this.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      cryptoKey,
      data
    );

    // Combine IV and encrypted data
    const combined = new Uint8Array(iv.length + encrypted.byteLength);
    combined.set(iv);
    combined.set(new Uint8Array(encrypted), iv.length);

    // Convert to base64
    return this.arrayBufferToBase64(combined.buffer);
  }

  async decrypt(encryptedText: string): Promise<string> {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    
    // Convert from base64
    const combined = this.base64ToArrayBuffer(encryptedText);
    
    // Extract IV and encrypted data
    const iv = combined.slice(0, 12);
    const encrypted = combined.slice(12);

    // Derive the same key using PBKDF2
    const keyMaterial = await this.crypto.subtle.importKey(
      'raw',
      encoder.encode(this.key),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );

    const cryptoKey = await this.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: encoder.encode('ai-agent-salt'), // Same salt as encryption
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );

    // Decrypt the data
    const decrypted = await this.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      cryptoKey,
      encrypted
    );

    return decoder.decode(decrypted);
  }

  async encryptObject(obj: any): Promise<string> {
    return this.encrypt(JSON.stringify(obj));
  }

  async decryptObject<T>(encryptedText: string): Promise<T> {
    const decrypted = await this.decrypt(encryptedText);
    return JSON.parse(decrypted);
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary);
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
}

// Generate a random state string for OAuth
export function generateState(): string {
  const cryptoInstance = (() => {
    if (typeof globalThis !== 'undefined' && (globalThis as any).crypto) {
      return (globalThis as any).crypto;
    }
    if (typeof (globalThis as any).window !== 'undefined' && (globalThis as any).window.crypto) {
      return (globalThis as any).window.crypto;
    }
    // Fallback to Node.js crypto.webcrypto
    return require('crypto').webcrypto;
  })();
  
  const array = cryptoInstance.getRandomValues(new Uint8Array(32));
  return Array.from(array, (byte: number) => byte.toString(16).padStart(2, '0')).join('');
}

// Validate email format
export function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

// Generate API key
export function generateApiKey(): string {
  const cryptoInstance = (() => {
    if (typeof globalThis !== 'undefined' && (globalThis as any).crypto) {
      return (globalThis as any).crypto;
    }
    if (typeof (globalThis as any).window !== 'undefined' && (globalThis as any).window.crypto) {
      return (globalThis as any).window.crypto;
    }
    // Fallback to Node.js crypto.webcrypto
    return require('crypto').webcrypto;
  })();
  
  const array = cryptoInstance.getRandomValues(new Uint8Array(32));
  return 'ak_' + Array.from(array, (byte: number) => byte.toString(16).padStart(2, '0')).join('');
}
