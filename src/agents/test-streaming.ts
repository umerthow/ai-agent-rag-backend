/**
 * Test script for Cloudflare Agents streaming functionality
 * This file demonstrates how to use the streaming AI service
 */

import { CloudflareAgentsService } from './cloudflareAgents';
import { AIChatService } from '../chat/aiChatService';

/**
 * Mock environment for testing
 */
const mockEnv = {
  AI: {
    run: async () => ({ response: 'Mock AI response' })
  },
  WORKFLOWS: {
    create: async (config: any) => ({
      id: `workflow-${Date.now()}`,
      status: 'created',
      ...config
    }),
    get: async (id: string) => ({
      id,
      status: 'completed',
      steps: [],
      progress: 100
    })
  },
  OPENAI_API_KEY: 'test-key',
  SUPABASE_URL: 'test-url',
  SUPABASE_ANON_KEY: 'test-key'
};

/**
 * Test the streaming functionality
 */
export async function testStreamingAgent() {
  console.log('🧪 Testing Cloudflare Agents Streaming...\n');

  try {
    // Create services
    const aiService = new AIChatService(mockEnv as any);
    const agentsService = new CloudflareAgentsService(mockEnv, aiService);

    // Test different message types
    const testMessages = [
      'Schedule a meeting with Samantha for tomorrow at 2pm',
      'Create a new contact for John Doe at Acme Corp',
      'Search for recent email about investment portfolios',
      'What is the weather like today?'
    ];

    for (const message of testMessages) {
      console.log(`\n📝 Testing: "${message}"`);
      console.log('─'.repeat(50));

      // Create streaming response
      const stream = await agentsService.streamAIResponse(
        message,
        'test-user',
        `session-${Date.now()}`
      );

      // Read streaming events
      const reader = stream.getReader();
      let eventCount = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = new TextDecoder().decode(value);
        const lines = text.split('\n');

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const event = JSON.parse(line.slice(6));
              eventCount++;
              
              if (event.type === 'step' && event.step) {
                console.log(`  ${event.step.status === 'running' ? '⏳' : '✅'} ${event.step.name}: ${event.step.message}`);
              } else if (event.type === 'completion') {
                console.log(`  🎉 ${event.message}`);
              }
            } catch (e) {
              // Skip malformed JSON
            }
          }
        }
      }

      console.log(`\n📊 Total events: ${eventCount}`);
    }

    console.log('\n✅ All tests completed successfully!');

  } catch (error) {
    console.error('❌ Test failed:', error);
  }
}

/**
 * Test workflow creation
 */
export async function testWorkflowCreation() {
  console.log('\n🔧 Testing Workflow Creation...\n');

  try {
    const aiService = new AIChatService(mockEnv as any);
    const agentsService = new CloudflareAgentsService(mockEnv, aiService);

    const workflow = await agentsService.createWorkflow('schedule_meeting', {
      contact: 'Samantha',
      time: '2pm',
      date: 'tomorrow'
    });

    console.log('✅ Workflow created:', {
      id: workflow.id,
      name: workflow.name,
      steps: workflow.steps?.length || 0
    });

  } catch (error) {
    console.error('❌ Workflow test failed:', error);
  }
}

// Export for use in other tests
export { mockEnv };
