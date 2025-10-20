/**
 * Cloudflare Workers utilities for handling subrequest limits
 */

export interface BatchProcessingOptions {
  maxConcurrency?: number;
  chunkSize?: number;
  delayBetweenChunks?: number;
  maxSubrequests?: number;
}

/**
 * Process items in batches to avoid Cloudflare Workers subrequest limits
 * Cloudflare Workers have a limit of 50 subrequests per request
 */
export class BatchProcessor {
  private static readonly DEFAULT_MAX_SUBREQUESTS = 30; // Much more conservative buffer
  private static readonly DEFAULT_CHUNK_SIZE = 5; // Smaller chunks
  private static readonly DEFAULT_DELAY = 200; // Longer delay

  /**
   * Process an array of items in controlled batches
   */
  static async processBatch<T, R>(
    items: T[],
    processor: (item: T) => Promise<R>,
    options: BatchProcessingOptions = {}
  ): Promise<(R | null)[]> {
    const {
      chunkSize = this.DEFAULT_CHUNK_SIZE,
      delayBetweenChunks = this.DEFAULT_DELAY,
    } = options;

    const results: (R | null)[] = [];

    for (let i = 0; i < items.length; i += chunkSize) {
      const chunk = items.slice(i, i + chunkSize);
      
      // Process chunk items concurrently
      const chunkPromises = chunk.map(async (item) => {
        try {
          return await processor(item);
        } catch (error) {
          const errorMsg = error instanceof Error ? error.message : String(error);
          
          // Handle subrequest limit errors specifically
          if (errorMsg.includes('Too many subrequests')) {
            console.error(`❌ BATCH PROCESSOR: Subrequest limit exceeded in chunk ${Math.floor(i / chunkSize) + 1}`);
            throw error; // Re-throw to stop processing
          }
          
          console.error('Error processing item:', error);
          return null; // Return null for failed items
        }
      });

      // Wait for current chunk to complete
      const chunkResults = await Promise.all(chunkPromises);
      results.push(...chunkResults);

      // Add delay between chunks to prevent rate limiting
      if (i + chunkSize < items.length && delayBetweenChunks > 0) {
        await this.delay(delayBetweenChunks);
      }
    }

    return results;
  }

  /**
   * Process items with explicit subrequest counting
   */
  static async processWithSubrequestLimit<T, R>(
    items: T[],
    processor: (item: T) => Promise<R>,
    subrequestsPerItem: number,
    options: BatchProcessingOptions = {}
  ): Promise<(R | null)[]> {
    const {
      maxSubrequests = this.DEFAULT_MAX_SUBREQUESTS,
      delayBetweenChunks = this.DEFAULT_DELAY,
    } = options;

    // Calculate safe chunk size based on subrequests per item
    const safeChunkSize = Math.floor(maxSubrequests / subrequestsPerItem);
    const chunkSize = Math.max(1, safeChunkSize);

    return this.processBatch(items, processor, {
      ...options,
      chunkSize,
      delayBetweenChunks,
    });
  }

  /**
   * Utility function to add delays
   */
  private static delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

/**
 * Email processing specific batch utilities
 */
export class EmailBatchProcessor {
  /**
   * Process emails with optimized batching for AI/RAG operations
   * Each email typically requires:
   * - 1 subrequest for embedding generation (OpenAI API)
   * - 2 subrequests for parallel database operations (documents + metadata)
   * - Additional internal API calls for Gmail/HubSpot data
   * Total: 5+ subrequests per email (being conservative)
   */
  static async processEmails<T>(
    emails: T[],
    processor: (email: T) => Promise<any>,
    options: BatchProcessingOptions = {}
  ): Promise<any[]> {
    const SUBREQUESTS_PER_EMAIL = 6; // Increased to be more conservative
    
    return BatchProcessor.processWithSubrequestLimit(
      emails,
      processor,
      SUBREQUESTS_PER_EMAIL,
      {
        maxSubrequests: 30, // Much more conservative limit
        delayBetweenChunks: 300, // Longer delay between chunks
        ...options,
      }
    );
  }
}

/**
 * Rate limiting utilities for external APIs
 */
export class RateLimiter {
  private static requestCounts = new Map<string, { count: number; resetTime: number }>();

  /**
   * Check if request is within rate limits
   */
  static checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
    const now = Date.now();
    const record = this.requestCounts.get(key);

    if (!record || now > record.resetTime) {
      // Reset window
      this.requestCounts.set(key, { count: 1, resetTime: now + windowMs });
      return true;
    }

    if (record.count >= maxRequests) {
      return false; // Rate limit exceeded
    }

    record.count++;
    return true;
  }

  /**
   * Get time until rate limit resets
   */
  static getResetTime(key: string): number {
    const record = this.requestCounts.get(key);
    if (!record) return 0;
    
    return Math.max(0, record.resetTime - Date.now());
  }
}

/**
 * Error handling utilities for batch processing
 */
export class BatchErrorHandler {
  /**
   * Categorize errors and determine if processing should continue
   */
  static shouldContinueOnError(error: Error): boolean {
    const retryableErrors = [
      'RATE_LIMITED',
      'TIMEOUT',
      'NETWORK_ERROR',
      'TEMPORARY_FAILURE',
    ];

    return !retryableErrors.some(type => error.message.includes(type));
  }

  /**
   * Create error summary for batch processing results
   */
  static createErrorSummary(results: (any | null)[]): {
    successful: number;
    failed: number;
    total: number;
    successRate: number;
  } {
    const successful = results.filter(r => r !== null).length;
    const failed = results.filter(r => r === null).length;
    const total = results.length;
    const successRate = total > 0 ? (successful / total) * 100 : 0;

    return { successful, failed, total, successRate };
  }
}
