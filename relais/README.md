# Le relais du tableau partagé

Ce petit programme fait passer les changements d'un tableau partagé d'un PC à l'autre. Il tourne gratuitement chez Cloudflare.

**Tu utilises seulement Classeur ?** Tu n'as rien à installer ici. Colle le code qu'on t'a donné dans Classeur, et c'est tout.

**Tu veux ton propre relais ?** Il te faut un compte Cloudflare gratuit, puis un clic :

[![Installer le relais](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/itsKobzzz/Classeur-Claude-CLI/tree/main/relais)

À la fin, ouvre l'adresse affichée : elle finit par `workers.dev`.

## Ce qu'il voit

Rien de lisible. Les cartes sont chiffrées sur ton PC avant de partir. La clé est dans le code d'invitation, et ce code ne passe jamais par le relais.

Un tableau que plus personne n'ouvre pendant six mois est effacé du relais. Il reste sur les PC de ceux qui l'ont.
