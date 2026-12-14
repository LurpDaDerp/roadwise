// The two marks on the map back to the car: you (a person seen from above, a soft beam fanning out
// ahead the way the phone points) and the car (a car on a white disc). Both are drawn square and
// centred on their point, so the same art sits right on Apple's map (centred views) and Google's
// (anchor 0.5, 0.5). Fixed colours: the map's tiles follow the system look, not the app's theme.
import { Ionicons } from '@expo/vector-icons';
import { View } from 'react-native';
import Svg, { Circle, Defs, Ellipse, LinearGradient, Path, RadialGradient, Stop } from 'react-native-svg';

/** The person mark's square, points; the person itself sits in the middle. */
export const YOU_SIZE = 132;
/** The car mark's square, points. */
export const CAR_SIZE = 48;
/** The beam and the person's blue (3:1 or better on light and dark tiles, as the route map's ring). */
export const YOU_INK = '#2F7BEA';

const C = YOU_SIZE / 2;

/** The beam: narrow at the person, wide and faded 56 pt ahead, its far edge a shallow arc. */
const BEAM = `M ${C - 7} ${C - 8} L ${C + 7} ${C - 8} L ${C + 30} ${C - 58} Q ${C} ${C - 66} ${C - 30} ${C - 58} Z`;

/** You: the beam (only with a heading) and the person, facing up; the caller turns the whole mark to the heading. */
export function YouMark({ beam }: { beam: boolean }) {
  return (
    <View collapsable={false} style={{ width: YOU_SIZE, height: YOU_SIZE }} testID="parked-you">
      <Svg width={YOU_SIZE} height={YOU_SIZE} viewBox={`0 0 ${YOU_SIZE} ${YOU_SIZE}`}>
        <Defs>
          <LinearGradient id="beam" x1="0" y1={C - 8} x2="0" y2={C - 64} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={YOU_INK} stopOpacity={0.55} />
            <Stop offset="1" stopColor={YOU_INK} stopOpacity={0} />
          </LinearGradient>
          <RadialGradient id="head" cx={C - 1.5} cy={C - 4.5} r={7} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#9CC2FF" />
            <Stop offset="1" stopColor="#2F6FD6" />
          </RadialGradient>
          <LinearGradient id="body" x1={C - 12} y1="0" x2={C + 12} y2="0" gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#1F5BC0" />
            <Stop offset="0.5" stopColor="#3D86F0" />
            <Stop offset="1" stopColor="#1F5BC0" />
          </LinearGradient>
        </Defs>
        {beam ? <Path d={BEAM} fill="url(#beam)" /> : null}
        {/* The white disc with a soft shadow. */}
        <Circle cx={C} cy={C + 1.5} r={19} fill="#000000" fillOpacity={0.2} />
        <Circle cx={C} cy={C} r={18} fill="#FFFFFF" />
        {/* Seen from above: the shoulders, a small arm at each side, the head a little ahead. */}
        <Ellipse cx={C} cy={C + 3} rx={11} ry={5.5} fill="url(#body)" />
        <Ellipse cx={C - 11} cy={C + 1.5} rx={2.6} ry={3.6} fill="#1F5BC0" />
        <Ellipse cx={C + 11} cy={C + 1.5} rx={2.6} ry={3.6} fill="#1F5BC0" />
        <Circle cx={C} cy={C - 2} r={6} fill="url(#head)" stroke="#FFFFFF" strokeWidth={1} />
      </Svg>
    </View>
  );
}

/** The car: a car glyph on a white disc with a dark ring, a soft shadow under it. */
export function CarMark() {
  return (
    <View collapsable={false} style={{ width: CAR_SIZE, height: CAR_SIZE, alignItems: 'center', justifyContent: 'center' }} testID="parked-car">
      <Svg width={CAR_SIZE} height={CAR_SIZE} viewBox={`0 0 ${CAR_SIZE} ${CAR_SIZE}`} style={{ position: 'absolute' }}>
        <Circle cx={CAR_SIZE / 2} cy={CAR_SIZE / 2 + 1.5} r={21} fill="#000000" fillOpacity={0.22} />
        <Circle cx={CAR_SIZE / 2} cy={CAR_SIZE / 2} r={20} fill="#1C1C1E" />
        <Circle cx={CAR_SIZE / 2} cy={CAR_SIZE / 2} r={17} fill="#FFFFFF" />
      </Svg>
      <Ionicons name="car-sport" size={22} color="#1C1C1E" accessible={false} />
    </View>
  );
}
