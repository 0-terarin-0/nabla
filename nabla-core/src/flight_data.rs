//! Derived flight quantities of a nominal run, for GUI charts and CSV export.
//!
//! Every value is obtained by re-evaluating the 6-DoF model
//! ([`crate::dynamics::flight_variables`]) at the states logged by the solver,
//! so the charts use exactly the same equations as the integration.

use anyhow::Result;
use csv::Writer;
use nalgebra::DVector;
use serde::Serialize;

use crate::dynamics::flight_variables;
use crate::parameter::Parameter;

const G0: f64 = 9.80665;

/// Maximum number of samples per series sent to the GUI.
pub const MAX_CHART_POINTS: usize = 2000;

/// One logged instant of the ballistic flight.
#[derive(Debug, Clone, Copy)]
struct Row {
    time: f64,
    altitude: f64,
    downrange: f64,
    vel_body: [f64; 3],
    acc_body_g: [f64; 3],
    dynamic_pressure_kpa: f64,
    aoa_deg: f64,
    sideslip_deg: f64,
    mach: f64,
    air_speed: f64,
}

/// Column-oriented time history (compact as JSON). All columns have equal length.
#[derive(Debug, Clone, Default, Serialize)]
pub struct FlightData {
    /// Engine burn time [s]. Samples with `time <= burnout_time` are "burning".
    pub burnout_time: f64,
    /// `(time [s], altitude [m])` at apogee.
    pub apogee: (f64, f64),

    pub time: Vec<f64>,
    /// Altitude above the launch point [m].
    pub altitude: Vec<f64>,
    /// Horizontal distance from the launch point [m].
    pub downrange: Vec<f64>,
    /// Body-frame velocity [m/s].
    pub vel_body: [Vec<f64>; 3],
    /// Body-frame acceleration [G].
    pub acc_body: [Vec<f64>; 3],
    /// Dynamic pressure [kPa].
    pub dynamic_pressure: Vec<f64>,
    /// Angle of attack [deg].
    pub aoa: Vec<f64>,
    /// Sideslip angle [deg].
    pub sideslip: Vec<f64>,
    pub mach: Vec<f64>,
    /// Air-relative speed [m/s].
    pub air_speed: Vec<f64>,

    /// Parachute descent from apogee (empty when no parachute is configured).
    pub parachute_time: Vec<f64>,
    pub parachute_altitude: Vec<f64>,
}

fn compute_rows(param: &Parameter, time_log: &[f64], state_log: &[DVector<f64>]) -> Vec<Row> {
    time_log
        .iter()
        .zip(state_log)
        .map(|(&t, x)| {
            let v = flight_variables(t, x, param);
            Row {
                time: t,
                altitude: -x[2],
                downrange: x[0].hypot(x[1]),
                vel_body: [x[3], x[4], x[5]],
                acc_body_g: [v.acc_body[0] / G0, v.acc_body[1] / G0, v.acc_body[2] / G0],
                dynamic_pressure_kpa: v.dynamic_pressure / 1000.0,
                aoa_deg: v.alpha.to_degrees(),
                sideslip_deg: v.beta.to_degrees(),
                mach: v.mach,
                air_speed: v.vel_air_body.norm(),
            }
        })
        .collect()
}

/// Indices kept when thinning `n` samples to about `MAX_CHART_POINTS`;
/// the first and last samples and every index in `keep` always survive.
fn thin_indices(n: usize, keep: &[usize]) -> Vec<usize> {
    let step = n.div_ceil(MAX_CHART_POINTS).max(1);
    (0..n)
        .filter(|&i| i % step == 0 || i + 1 == n || keep.contains(&i))
        .collect()
}

fn write_csv(path: &str, rows: &[Row]) -> Result<()> {
    let mut wtr = Writer::from_path(path)?;
    wtr.write_record([
        "Time[s]",
        "Altitude[m]",
        "Downrange[m]",
        "VelBodyX[m/s]",
        "VelBodyY[m/s]",
        "VelBodyZ[m/s]",
        "AccBodyX[G]",
        "AccBodyY[G]",
        "AccBodyZ[G]",
        "DynamicPressure[kPa]",
        "AoA[deg]",
        "Sideslip[deg]",
        "Mach[-]",
        "AirSpeed[m/s]",
    ])?;
    for r in rows {
        wtr.write_record(
            [
                r.time,
                r.altitude,
                r.downrange,
                r.vel_body[0],
                r.vel_body[1],
                r.vel_body[2],
                r.acc_body_g[0],
                r.acc_body_g[1],
                r.acc_body_g[2],
                r.dynamic_pressure_kpa,
                r.aoa_deg,
                r.sideslip_deg,
                r.mach,
                r.air_speed,
            ]
            .map(|v| v.to_string()),
        )?;
    }
    wtr.flush()?;
    Ok(())
}

/// Compute derived quantities, write them at full resolution to `csv_path`,
/// and return a thinned copy for the GUI.
pub fn build_flight_data(
    param: &Parameter,
    time_log: &[f64],
    state_log: &[DVector<f64>],
    apogee_idx: usize,
    time_para: &[f64],
    state_para: &[DVector<f64>],
    csv_path: &str,
) -> Result<FlightData> {
    let rows = compute_rows(param, time_log, state_log);
    write_csv(csv_path, &rows)?;

    let burnout_time = param.engine.time_act;
    // Keep both samples around burnout so the burning/coasting split has no gap.
    let first_coast = rows.iter().position(|r| r.time > burnout_time);
    let mut keep = vec![apogee_idx];
    if let Some(i) = first_coast {
        keep.push(i);
        keep.push(i.saturating_sub(1));
    }

    let mut fd = FlightData {
        burnout_time,
        apogee: (rows[apogee_idx].time, rows[apogee_idx].altitude),
        ..Default::default()
    };
    for i in thin_indices(rows.len(), &keep) {
        let r = &rows[i];
        fd.time.push(r.time);
        fd.altitude.push(r.altitude);
        fd.downrange.push(r.downrange);
        for k in 0..3 {
            fd.vel_body[k].push(r.vel_body[k]);
            fd.acc_body[k].push(r.acc_body_g[k]);
        }
        fd.dynamic_pressure.push(r.dynamic_pressure_kpa);
        fd.aoa.push(r.aoa_deg);
        fd.sideslip.push(r.sideslip_deg);
        fd.mach.push(r.mach);
        fd.air_speed.push(r.air_speed);
    }

    if param.para.vel_para_1st > 0.0 {
        let n = time_para.len().min(state_para.len());
        for i in thin_indices(n, &[]) {
            fd.parachute_time.push(time_para[i]);
            fd.parachute_altitude.push(-state_para[i][2]);
        }
    }

    Ok(fd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinning_keeps_endpoints_and_requested_indices() {
        let idx = thin_indices(10_000, &[4321]);
        assert!(idx.len() <= MAX_CHART_POINTS + 2);
        assert_eq!(idx.first(), Some(&0));
        assert_eq!(idx.last(), Some(&9_999));
        assert!(idx.contains(&4321));
        assert!(idx.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn short_series_is_not_thinned() {
        assert_eq!(thin_indices(5, &[]), vec![0, 1, 2, 3, 4]);
    }
}
