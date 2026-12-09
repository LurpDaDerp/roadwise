/**
 * "Only with my car" (Settings › Your car; iPhone and Android): automatic drives start only while a
 * paired car (or CarPlay, Android Auto) is connected. Native's detector holds the start
 * (`setCarOnlyStart` hands the choice over); a Start drive never waits on it.
 * - Grayed out while no car is paired, and read as off then (native ignores it with no car too).
 * - Turning it on with automatic drives switched off turns them on as well; turning it off leaves
 *   them as they are.
 * - A car unpaired while it is on (the last one forgotten): it is stored off, so pairing a car later
 *   does not bring it back on its own.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { Db } from '@/data/db';
import { useDb } from '@/data/queries/context';
import { setAutoDrivesEnabled } from '@/features/autoDrives/useAutoDrives';

import { readAutoDetectEnabled, readCarOnly, setCarOnlyStart } from './port';

/**
 * Stores the choice and hands it to native; on, with automatic drives switched off, also switches
 * them on (every mounted screen reads the new status). Resolves false when it could not be stored.
 */
export async function setCarOnlyChoice(db: Db, on: boolean): Promise<boolean> {
  try {
    await setCarOnlyStart(db, on);
  } catch {
    return false;
  }
  if (on && !(await readAutoDetectEnabled(db))) await setAutoDrivesEnabled(true);
  return true;
}

/** `pairedCars`: the paired cars now, or null while the car link has not been read. */
export function useCarOnly(pairedCars: number | null) {
  const db = useDb();
  const [stored, setStored] = useState<boolean | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reread = useCallback(() => {
    void readCarOnly(db).then((on) => {
      if (alive.current) setStored(on);
    });
  }, [db]);
  useFocusEffect(reread);

  // The last car forgotten while it is on: it goes off.
  const noCar = pairedCars === 0;
  useEffect(() => {
    if (!noCar || stored !== true) return;
    void setCarOnlyChoice(db, false).then(() => {
      if (alive.current) setStored(false);
    });
  }, [noCar, stored, db]);

  const flip = useCallback(
    (next: boolean) => {
      if (pairedCars === null || pairedCars === 0) return;
      setStored(next);
      void setCarOnlyChoice(db, next).then((ok) => {
        if (!ok) reread();
      });
    },
    [db, pairedCars, reread]
  );

  return { value: stored === true && pairedCars !== null && pairedCars > 0, disabled: pairedCars === null || pairedCars === 0, flip };
}
