// Vercel Serverless Function - Proxy antara Telegram dan HuggingFace OpenClaw

const HF_SPACE_URL = process.env.HF_SPACE_URL;
const HF_API_TOKEN = process.env.HF_API_TOKEN;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY;
const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';

export const config = {
  maxDuration: 30,
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const update = req.body;
  const chatId = update.message?.chat?.id;
  const messageText = update.message?.text;
  const userId = update.message?.from?.id;

  console.log(`[${new Date().toISOString()}] Message from ${userId}: ${messageText?.substring(0, 50)}...`);

  if (!chatId || !messageText) {
    return res.status(400).json({ error: 'Invalid message format' });
  }

  try {
    let response = await forwardToHuggingFace(chatId, userId, messageText);
    
    if (!response.success) {
      console.log('HF failed, falling back to NVIDIA API...');
      response = await forwardToNVIDIA(chatId, userId, messageText);
    }

    await sendToTelegram(chatId, response.text, response.reasoning);

    return res.status(200).json({ 
      ok: true, 
      processed_by: response.source,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error('Error:', error);
    
    await sendToTelegram(
      chatId, 
      "⚠️ *Error*\n\nMaaf, terjadi kesalahan. Silakan coba lagi.",
      null
    );

    return res.status(500).json({ 
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
}

async function forwardToHuggingFace(chatId, userId, message) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);

    const response = await fetch(`${HF_SPACE_URL}/api/message`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(HF_API_TOKEN && { 'Authorization': `Bearer ${HF_API_TOKEN}` })
      },
      body: JSON.stringify({
        message: message,
        user_id: userId,
        chat_id: chatId,
        timestamp: Date.now(),
        source: 'telegram'
      }),
      signal: controller.signal
    });

    clearTimeout(timeout);

    if (!response.ok) {
      throw new Error(`HF HTTP ${response.status}`);
    }

    const data = await response.json();
    
    return {
      success: true,
      text: data.reply || data.message?.content || "No response",
      reasoning: data.reasoning_content || data.thinking,
      source: 'huggingface'
    };

  } catch (error) {
    console.log('HF Error:', error.message);
    return { success: false, error: error.message };
  }
}

async function forwardToNVIDIA(chatId, userId, message) {
  try {
    const response = await fetch(`${NVIDIA_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${NVIDIA_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'z-ai/glm4.7',
        messages: [
          {
            role: 'system',
            content: 'You are a helpful AI assistant. Think step by step before responding.'
          },
          {
            role: 'user',
            content: message
          }
        ],
        temperature: 0.7,
        max_tokens: 4096,
        stream: false,
        chat_template_kwargs: {
          enable_thinking: true,
          clear_thinking: false
        }
      })
    });

    if (!response.ok) {
      throw new Error(`NVIDIA API HTTP ${response.status}`);
    }

    const data = await response.json();
    const choice = data.choices?.[0];
    
    return {
      success: true,
      text: choice?.message?.content || "No response",
      reasoning: choice?.message?.reasoning_content || null,
      source: 'nvidia-direct'
    };

  } catch (error) {
    console.error('NVIDIA API Error:', error);
    throw error;
  }
}

async function sendToTelegram(chatId, text, reasoning = null) {
  let formattedText = text;
  if (reasoning) {
    formattedText = `💭 *Thinking:*\n_${reasoning.substring(0, 200)}${reasoning.length > 200 ? '...' : ''}_\n\n${text}`;
  }

  const chunks = splitMessage(formattedText, 4000);
  
  for (const chunk of chunks) {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: chunk,
        parse_mode: 'Markdown',
        disable_web_page_preview: true
      })
    });
  }
}

function splitMessage(text, maxLength) {
  if (text.length <= maxLength) return [text];
  
  const chunks = [];
  let current = '';
  
  for (const line of text.split('\n')) {
    if ((current + line).length > maxLength) {
      chunks.push(current.trim());
      current = line + '\n';
    } else {
      current += line + '\n';
    }
  }
  
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}
