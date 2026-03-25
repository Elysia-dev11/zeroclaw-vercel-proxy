export default function handler(req, res) {
  res.status(200).json({ 
    status: 'ok', 
    service: 'openclaw-vercel-proxy',
    timestamp: new Date().toISOString(),
    version: '1.0.0'
  });
}
