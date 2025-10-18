#!/bin/bash

# Deployment script for AI Agent RAG Backend

set -e

echo "🚀 Starting deployment process..."

# Check if wrangler is installed
if ! command -v wrangler &> /dev/null; then
    echo "❌ Wrangler CLI not found. Please install it first:"
    echo "npm install -g wrangler"
    exit 1
fi

# Check if user is logged in to Cloudflare
if ! wrangler whoami &> /dev/null; then
    echo "❌ Not logged in to Cloudflare. Please run:"
    echo "wrangler login"
    exit 1
fi

# Get environment (default to staging)
ENVIRONMENT=${1:-staging}

if [[ "$ENVIRONMENT" != "staging" && "$ENVIRONMENT" != "production" ]]; then
    echo "❌ Invalid environment. Use 'staging' or 'production'"
    exit 1
fi

echo "📦 Building project..."
npm run build

echo "🔍 Running type checks..."
npm run type-check

echo "🧪 Running tests..."
npm run test

echo "📋 Running linting..."
npm run lint

echo "🌍 Deploying to $ENVIRONMENT environment..."

if [[ "$ENVIRONMENT" == "production" ]]; then
    echo "⚠️  Deploying to PRODUCTION. Are you sure? (y/N)"
    read -r response
    if [[ ! "$response" =~ ^[Yy]$ ]]; then
        echo "Deployment cancelled."
        exit 0
    fi
    
    wrangler deploy --env production
else
    wrangler deploy --env staging
fi

echo "✅ Deployment completed successfully!"

if [[ "$ENVIRONMENT" == "staging" ]]; then
    echo "🔗 Staging URL: https://ai-agent-rag-backend-staging.your-domain.workers.dev"
else
    echo "🔗 Production URL: https://ai-agent-rag-backend-production.your-domain.workers.dev"
fi

echo ""
echo "📊 Next steps:"
echo "1. Test the deployed endpoints"
echo "2. Update frontend configuration with new API URLs"
echo "3. Monitor logs for any issues"
echo "4. Update documentation if needed"
