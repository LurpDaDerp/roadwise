import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { UiGallery } from '@/ui/gallery/UiGallery';

// The count-up runs on requestAnimationFrame; drive it with fake timers inside act() so no frame
// lands after a test has finished.
beforeEach(() => jest.useFakeTimers());
afterEach(async () => {
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  jest.useRealTimers();
});

test.each(['light', 'dark'] as const)('the gallery renders every primitive in %s', async (scheme) => {
  await render(
    <SafeAreaProvider>
      <UiGallery initialScheme={scheme} />
    </SafeAreaProvider>
  );
  expect(screen.getByRole('header', { name: 'Design system' })).toBeOnTheScreen();
  expect(screen.getByLabelText('maya_drives')).toBeOnTheScreen();
  expect(screen.getByText('Take your first drive')).toBeOnTheScreen();
});

test('the gallery switches theme and reduce motion', async () => {
  await render(
    <SafeAreaProvider>
      <UiGallery />
    </SafeAreaProvider>
  );
  await fireEvent.press(screen.getByRole('tab', { name: 'Dark' }));
  expect(screen.getByRole('tab', { name: 'Dark' })).toBeSelected();
  await fireEvent.press(screen.getByRole('switch', { name: 'Reduce motion' }));
  expect(screen.getByRole('switch', { name: 'Reduce motion' })).toBeChecked();
});

test('the gallery shows the five merit cards, each shining from tier 3, and Pause holds the shine', async () => {
  await render(
    <SafeAreaProvider>
      <UiGallery initialScheme="dark" />
    </SafeAreaProvider>
  );
  const H = { includeHiddenElements: true } as const;
  for (const tier of [1, 2, 3, 4, 5]) expect(screen.getByTestId(`gallery-merit-card-${tier}`)).toBeOnTheScreen();
  expect(screen.queryByTestId('gallery-merit-shine-2', H)).toBeNull();
  expect(screen.getAllByTestId('gallery-merit-shine-3-streaks', H).length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('gallery-merit-shine-5-glare', H).length).toBeGreaterThan(0);
  await fireEvent.press(screen.getByTestId('gallery-merit-pause'));
  await act(async () => {
    jest.advanceTimersByTime(3000);
  });
  expect(screen.getByTestId('gallery-merit-pause')).toHaveTextContent('Play');
  expect(screen.getAllByTestId('gallery-merit-shine-4-streaks', H).length).toBeGreaterThan(0);
});

test('the gallery previews any hour with any weather: the page sky, its weather layer and a scene card', async () => {
  await render(
    <SafeAreaProvider>
      <UiGallery />
    </SafeAreaProvider>
  );
  expect(screen.getByTestId('sky-backdrop', { includeHiddenElements: true })).toBeOnTheScreen();
  expect(screen.queryByTestId('sky-ambient', { includeHiddenElements: true })).toBeNull();
  // The preview's greeting sits on the sky in the white sky ink.
  expect(screen.getByRole('header', { name: 'Hey, maya' })).toHaveStyle({ color: '#FFFFFF' });
  await fireEvent.press(screen.getByRole('button', { name: 'dusk' }));
  await fireEvent.press(screen.getByRole('button', { name: 'rain' }));
  expect(screen.getByRole('button', { name: 'dusk' })).toBeSelected();
  expect(screen.getByTestId('sky-ambient', { includeHiddenElements: true })).toBeOnTheScreen();
});
