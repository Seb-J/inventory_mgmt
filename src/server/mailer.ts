// Transport des mails : SMTP si configuré, sinon mode démo (rien ne part, l'admin lit les mails
// dans l'interface et peut transmettre lui-même un lien d'invitation).

import type { Config } from './config.ts';
import type { MailTransport } from './services/mail.ts';

export async function createMailTransport(config: Config): Promise<MailTransport> {
  if (!config.smtpUrl) {
    return {
      real: false,
      async send(mail) {
        console.log(`[mail non envoyé : SMTP non configuré] ${mail.to} | ${mail.subject}`);
      },
    };
  }
  const { createTransport } = await import('nodemailer');
  const transporter = createTransport(config.smtpUrl);
  return {
    real: true,
    async send(mail) {
      await transporter.sendMail({ from: config.mailFrom, to: mail.to, subject: mail.subject, text: mail.text });
    },
  };
}
