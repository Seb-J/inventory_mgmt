// Scanner de QR dans l'application. Utilise le détecteur natif du téléphone quand il existe
// (Chrome sur Android), sinon un décodeur embarqué. La saisie du mini-code imprimé reste
// toujours possible : étiquette abîmée, caméra refusée, ordinateur de bureau.

import { ActionIcon, Box, Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { IconBulb, IconBulbOff } from '@tabler/icons-react';
import QrScanner from 'qr-scanner';
import { useEffect, useRef, useState } from 'react';

import { CODE_LENGTH, parseScan } from '../../shared/codes.ts';
import { useI18n } from '../i18n/index.ts';
import { Notice } from './common.tsx';

/** Dernière fiche (outil ou lieu) quittée, et quand. */
let justLeft: { code: string; at: number } | null = null;

/**
 * À appeler en quittant une fiche. Si l'on revient au scanner dans la foulée, l'étiquette est en
 * général encore devant la caméra : sans cela, la même fiche se rouvrirait aussitôt, et un second
 * appui rangerait l'outil qu'on vient de prendre.
 */
export function noteSheetLeft(code: string): void {
  justLeft = { code, at: Date.now() };
}

/** On revient « dans la foulée » si la fiche a été quittée il y a moins que ce délai. */
const RETURN_WINDOW = 5000;
/** Le code ignoré redevient lisible une fois sorti du champ pendant ce délai. */
const OUT_OF_FRAME = 2000;

interface Props {
  hint: string;
  /** Reçoit le texte brut d'un QR, ou le code saisi à la main. */
  onDetect: (text: string) => void;
}

export function Scanner({ hint, onDetect }: Props) {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerRef = useRef<QrScanner | null>(null);
  const handler = useRef(onDetect);
  const [cameraError, setCameraError] = useState(false);
  const [flash, setFlash] = useState({ available: false, on: false });
  const [manual, setManual] = useState('');

  useEffect(() => {
    handler.current = onDetect;
  }, [onDetect]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    // La caméra voit le même QR plusieurs fois par seconde : on ne le signale qu'une fois.
    let last = { text: '', at: 0 };
    // Code de la fiche qu'on vient de quitter : ignoré tant qu'il n'est pas sorti du champ.
    const mountedAt = Date.now();
    // `lastSeen` reste vide tant qu'aucune image n'a été analysée : le redémarrage de la caméra et sa
    // mise au point prennent parfois plus d'une seconde, et ce temps mort ne doit pas compter comme
    // « l'étiquette est sortie du champ ».
    let ignored: { code: string; lastSeen: number | null } | null =
      justLeft && mountedAt - justLeft.at < RETURN_WINDOW ? { code: justLeft.code, lastSeen: null } : null;

    const scanner = new QrScanner(
      video,
      (result) => {
        const now = Date.now();
        if (ignored && parseScan(result.data)?.code === ignored.code) {
          ignored.lastSeen = now;
          return;
        }
        ignored = null;
        if (result.data === last.text && now - last.at < 2500) return;
        last = { text: result.data, at: now };
        handler.current(result.data);
      },
      {
        // Appelé pour chaque image sans QR : c'est ainsi qu'on sait que l'étiquette a quitté le champ.
        onDecodeError: () => {
          if (!ignored) return;
          const now = Date.now();
          if (ignored.lastSeen === null) ignored.lastSeen = now;
          else if (now - ignored.lastSeen > OUT_OF_FRAME) ignored = null;
        },
        preferredCamera: 'environment',
        highlightScanRegion: true,
        highlightCodeOutline: true,
        maxScansPerSecond: 10,
        returnDetailedScanResult: true,
      },
    );
    scannerRef.current = scanner;

    scanner
      .start()
      .then(async () => {
        const available = await scanner.hasFlash().catch(() => false);
        if (!cancelled) setFlash({ available, on: false });
      })
      .catch(() => {
        if (!cancelled) setCameraError(true);
      });

    return () => {
      cancelled = true;
      scanner.stop();
      scanner.destroy();
      scannerRef.current = null;
      // La précaution ne vaut que pour ce retour-ci : rouvrir le scanner plus tard, exprès, relit le même code.
      // (Le délai écarte le démontage immédiat que React fait en mode développement.)
      if (Date.now() - mountedAt > 500) justLeft = null;
    };
  }, []);

  const toggleFlash = (): void => {
    const scanner = scannerRef.current;
    if (!scanner) return;
    void scanner
      .toggleFlash()
      .then(() => setFlash({ available: true, on: scanner.isFlashOn() }))
      .catch(() => undefined);
  };

  const submitManual = (event: React.FormEvent): void => {
    event.preventDefault();
    if (manual.trim() === '') return;
    onDetect(manual);
    setManual('');
  };

  return (
    <Stack gap="md">
      {cameraError ? (
        <Notice>{t('scan.cameraError')}</Notice>
      ) : (
        <Box pos="relative" style={{ borderRadius: 12, overflow: 'hidden', background: '#000' }}>
          <video
            ref={videoRef}
            playsInline
            muted
            data-testid="scanner-video"
            style={{ width: '100%', height: 'min(58dvh, 480px)', objectFit: 'cover', display: 'block' }}
          />
          {flash.available && (
            <ActionIcon
              pos="absolute"
              bottom={12}
              right={12}
              size="xl"
              radius="xl"
              variant={flash.on ? 'filled' : 'default'}
              color="yellow"
              onClick={toggleFlash}
              aria-label={t('scan.torch')}
            >
              {flash.on ? <IconBulb size={22} /> : <IconBulbOff size={22} />}
            </ActionIcon>
          )}
        </Box>
      )}
      <Text ta="center" c="dimmed" size="sm">
        {hint}
      </Text>
      <form onSubmit={submitManual}>
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <TextInput
            label={t('scan.manual')}
            placeholder="AB2C9Z"
            value={manual}
            onChange={(event) => setManual(event.currentTarget.value.toUpperCase())}
            maxLength={CODE_LENGTH + 4}
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            style={{ flex: 1 }}
            styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', letterSpacing: 2 } }}
            data-testid="manual-code"
          />
          <Button type="submit" data-testid="manual-submit">
            {t('scan.go')}
          </Button>
        </Group>
      </form>
    </Stack>
  );
}
