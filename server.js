/**
 * ImmoCopy IA — Backend sécurisé
 * 
 * Rôle : protéger la clé Claude API côté serveur,
 * gérer les quotas d'utilisation et les abonnements Stripe.
 * 
 * Stack : Node.js + Express
 * Installation : npm install express cors stripe @anthropic-ai/sdk dotenv
 * Lancement    : node server.js
 */

require('dotenv').config();
const express  = require('express');
const cors     = require('cors');
const Stripe   = require('stripe');
const Anthropic = require('@anthropic-ai/sdk');

const app    = express();
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const claude = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.use(cors({ origin: process.env.FRONTEND_URL || 'http://localhost:3000' }));
app.use(express.json());

// ── Simulation d'une base d'utilisateurs (remplacer par Supabase/Postgres) ──
const users = {
  'user_demo': { plan: 'pro', used: 0, limit: 50 }
};

// ── MASTER PROMPT (identique au front, mais ici il est sécurisé) ──
const SYSTEM_PROMPT = `Tu es un expert en rédaction d'annonces immobilières françaises avec 15 ans d'expérience dans les meilleures agences du pays.
Tu rédiges des annonces percutantes, honnêtes et parfaitement optimisées pour les portails immobiliers (SeLoger, LeBonCoin, Logic-Immo, PAP).

Règles de rédaction impératives :
1. TITRE : Commence par un titre accrocheur et informatif (max 80 caractères). Format: [TYPE] [SURFACE]m² - [POINT FORT PRINCIPAL] - [VILLE/QUARTIER]
2. CORPS : Rédige en paragraphes fluides et engageants. Pas de bullet points. Pas de balises HTML.
3. ACCROCHE : La première phrase doit capturer immédiatement l'attention.
4. STRUCTURE : Accroche → Description du bien → Points forts → Quartier/situation → Appel à l'action
5. STYLE : Adapte précisément au ton demandé. Vocabulaire varié, aucune répétition.
6. HONNÊTETÉ : Ne jamais inventer de caractéristiques non mentionnées.
7. APPEL À L'ACTION : Termine toujours par une invitation concrète à la visite ou au contact.
8. LONGUEUR : Respecte impérativement la longueur demandée.`;

// ══════════════════════════════════════════
//  ROUTE : Génération d'annonce
// ══════════════════════════════════════════
app.post('/api/generate', async (req, res) => {
  const userId = req.headers['x-user-id'] || 'user_demo'; // Auth à implémenter
  const user   = users[userId];

  // Vérification quota
  if (!user) return res.status(401).json({ error: 'Utilisateur non trouvé' });
  if (user.used >= user.limit) {
    return res.status(429).json({
      error: 'Quota mensuel atteint',
      limit: user.limit,
      used: user.used,
      upgrade_url: 'https://votresite.com/upgrade'
    });
  }

  const {
    type, transac, surface, pieces, etage,
    prix, dpe, lieu, extras, atouts,
    longueur, langue, tone
  } = req.body;

  // Validation minimale
  if (!type || !surface) {
    return res.status(400).json({ error: 'Champs requis manquants : type, surface' });
  }

  const userPrompt = `Rédige une annonce immobilière avec ces caractéristiques :

TYPE : ${type} | TRANSACTION : ${transac || 'Vente'}
SURFACE : ${surface} m² | PIÈCES : ${pieces || 'N/C'}${etage ? ' | ÉTAGE : ' + etage : ''}
PRIX : ${prix || 'Sur demande'}${dpe ? ' | DPE : ' + dpe : ''}
LOCALISATION : ${lieu || 'À préciser'}
POINTS FORTS : ${(atouts || []).join(', ') || 'Non précisés'}
${extras ? 'INFORMATIONS COMPLÉMENTAIRES : ' + extras : ''}

STYLE DEMANDÉ : ${tone || 'professionnel et chaleureux'}
LONGUEUR : ${longueur || 'standard, 200-280 mots'}
LANGUE : ${langue || 'Français'}`;

  try {
    const message = await claude.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userPrompt }]
    });

    const annonce = message.content[0].text;

    // Incrément du quota
    user.used++;

    return res.json({
      annonce,
      quota: { used: user.used, limit: user.limit, remaining: user.limit - user.used }
    });

  } catch (err) {
    console.error('Claude API error:', err);
    return res.status(500).json({ error: 'Erreur lors de la génération' });
  }
});

// ══════════════════════════════════════════
//  ROUTE : Créer une session Stripe Checkout
// ══════════════════════════════════════════
app.post('/api/checkout', async (req, res) => {
  const { plan } = req.body; // 'starter' | 'pro' | 'agence'

  const prices = {
    starter: process.env.STRIPE_PRICE_STARTER,  // 9.99€/mois  — 20 annonces
    pro:     process.env.STRIPE_PRICE_PRO,      // 19.99€/mois — 50 annonces
    agence:  process.env.STRIPE_PRICE_AGENCE    // 49.99€/mois — illimité
  };

  if (!prices[plan]) return res.status(400).json({ error: 'Plan invalide' });

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: prices[plan], quantity: 1 }],
      success_url: `${process.env.FRONTEND_URL}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:  `${process.env.FRONTEND_URL}/pricing`,
      metadata: { plan }
    });

    res.json({ url: session.url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════
//  ROUTE : Webhook Stripe (gestion abonnements)
// ══════════════════════════════════════════
app.post('/api/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  switch (event.type) {
    case 'checkout.session.completed':
      // TODO : Activer l'abonnement en base de données
      console.log('Nouvel abonnement :', event.data.object.metadata.plan);
      break;
    case 'customer.subscription.deleted':
      // TODO : Désactiver l'accès
      console.log('Abonnement annulé');
      break;
  }

  res.json({ received: true });
});

// ══════════════════════════════════════════
//  ROUTE : Stats utilisateur
// ══════════════════════════════════════════
app.get('/api/quota', (req, res) => {
  const userId = req.headers['x-user-id'] || 'user_demo';
  const user = users[userId];
  if (!user) return res.status(401).json({ error: 'Non trouvé' });
  res.json({ used: user.used, limit: user.limit, remaining: user.limit - user.used });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`ImmoCopy API démarrée sur http://localhost:${PORT}`));
