#!/bin/bash

set -e  # Exit on any error

ENV=${1:-staging}
ENV_FILE="../.env.$ENV"

if [ ! -f "$ENV_FILE" ]; then
    echo "❌ Environment file $ENV_FILE not found!"
    exit 1
fi

echo "🔐 Deploying secrets for $ENV environment..."
echo "📁 Reading from $ENV_FILE"

# Counter for progress
count=0
total=$(grep -c "^[^#].*=" "$ENV_FILE" || echo "0")

# Read secrets from .env file and set them
while IFS='=' read -r key value; do
    # Skip comments and empty lines
    if [[ $key =~ ^#.*$ ]] || [[ -z $key ]] || [[ -z $value ]]; then
        continue
    fi
    
    # Remove quotes from value if present
    value=$(echo "$value" | sed 's/^"//;s/"$//')
    
    count=$((count + 1))
    echo "[$count/$total] Setting $key..."
    
    # Use echo to pipe the value to avoid issues with special characters
    echo "$value" | npx wrangler secret put "$key" --env "$ENV"
    
done < "$ENV_FILE"

echo "✅ Successfully deployed $count secrets to $ENV environment!"
echo "🚀 You can now deploy your worker with: npm run deploy:$ENV"