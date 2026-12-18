<?php

use CodeIgniter\Router\RouteCollection;

/** @var RouteCollection $routes */
$routes->get('/', 'Home::index');

$routes->group('api/admin', static function (RouteCollection $routes) {
    $routes->post('login', 'Api\AdminAuthController::login');
    $routes->post('logout', 'Api\AdminAuthController::logout');
    $routes->get('session', 'Api\AdminAuthController::session');

    $routes->get('departments', 'Api\AdminEmployeeController::departments');
    $routes->post('departments', 'Api\AdminEmployeeController::createDepartment');
    $routes->get('employees', 'Api\AdminEmployeeController::index');
    $routes->post('employees', 'Api\AdminEmployeeController::create');
    $routes->get('employees/(:num)', 'Api\AdminEmployeeController::show/$1');
    $routes->put('employees/(:num)', 'Api\AdminEmployeeController::update/$1');
    $routes->get('employees/(:num)/history', 'Api\AdminEmployeeController::history/$1');
    $routes->get('employees/(:num)/templates', 'Api\AdminEnrollmentController::employeeTemplates/$1');
    $routes->post('employees/(:num)/consent', 'Api\AdminEmployeeController::grantConsent/$1');
    $routes->post('consents/(:num)/withdraw', 'Api\AdminEmployeeController::withdrawConsent/$1');

    $routes->get('enrollment/config', 'Api\AdminEnrollmentController::config');
    $routes->get('enrollment/sessions', 'Api\AdminEnrollmentController::index');
    $routes->post('enrollment/sessions', 'Api\AdminEnrollmentController::create');
    $routes->get('enrollment/sessions/(:num)', 'Api\AdminEnrollmentController::show/$1');
    $routes->post('enrollment/sessions/(:num)/captures', 'Api\AdminEnrollmentController::captures/$1');
    $routes->post('enrollment/sessions/(:num)/submit', 'Api\AdminEnrollmentController::submit/$1');
    $routes->post('enrollment/sessions/(:num)/review', 'Api\AdminEnrollmentController::review/$1');
    $routes->post('enrollment/sessions/(:num)/cancel', 'Api\AdminEnrollmentController::cancel/$1');
    $routes->post('templates/(:num)/revoke', 'Api\AdminEnrollmentController::revokeTemplate/$1');
    $routes->get('models', 'Api\AdminEnrollmentController::models');

    $routes->get('devices', 'Api\AdminDeviceController::index');
    $routes->post('devices/(:segment)/approve', 'Api\AdminDeviceController::approve/$1');
    $routes->post('devices/(:segment)/revoke', 'Api\AdminDeviceController::revoke/$1');
    $routes->get('template-packages/latest', 'Api\AdminDeviceController::latestPackage');
    $routes->post('template-packages/build', 'Api\AdminDeviceController::buildPackage');

    $routes->get('stats', 'Api\AdminSystemController::stats');
    $routes->get('attendance', 'Api\AdminSystemController::attendance');
    $routes->get('audit-logs', 'Api\AdminSystemController::auditLogs');
    $routes->get('settings', 'Api\AdminSystemController::settings');
    $routes->put('settings', 'Api\AdminSystemController::updateSettings');
    $routes->get('schedules', 'Api\AdminSystemController::schedules');
    $routes->put('schedules', 'Api\AdminSystemController::updateSchedules');
});

$routes->group('api/device', static function (RouteCollection $routes) {
    $routes->post('register', 'Api\DeviceController::register');
    $routes->get('package-public-key', 'Api\DeviceController::packagePublicKey');
    $routes->get('config', 'Api\DeviceController::config');
    $routes->get('template-package', 'Api\DeviceController::templatePackage');
    $routes->post('attendance/batch', 'Api\DeviceController::attendanceBatch');
});
