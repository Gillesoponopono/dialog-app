# Sécurité et conformité Solvéo (document fictif)

## Hébergement

- Données hébergées en France, dans deux centres de données situés en région parisienne (Paris et Saclay), avec réplication entre les deux sites.
- Aucune donnée n'est transférée hors de l'Union européenne, y compris pour le support.
- Sauvegardes chiffrées quotidiennes, conservées 35 jours.

## Certifications et audits

- Certification ISO/IEC 27001 obtenue en mars 2025, renouvelée en mars 2026 (certificat n° FR-27K-0457).
- Test d'intrusion annuel par un cabinet indépendant ; dernier test : juin 2026, aucune vulnérabilité critique ouverte.
- Conformité RGPD : registre de traitement à jour, délégué à la protection des données (DPO) désigné, accord de traitement des données (DPA) prêt à signer.

## Données traitées

- Données de consommation énergétique et données d'ambiance (température, CO₂, humidité).
- Aucune donnée personnelle des occupants : les capteurs ne comptent pas les personnes et n'utilisent ni caméra ni microphone.
- Chiffrement AES-256 au repos et TLS 1.3 en transit.

## Accès

- Authentification unique (SSO) compatible avec Microsoft Entra ID et Okta.
- Droits par immeuble et par rôle ; journal des accès conservé 12 mois.
- Réversibilité : export complet des données au format CSV et via API à tout moment, et en fin de contrat sous 30 jours.
